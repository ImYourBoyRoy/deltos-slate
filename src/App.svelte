<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { Autosave } from './lib/autosave';
  import { TOUR } from './lib/tour';
  import VersionsDialog from './components/VersionsDialog.svelte';
  import { DocumentRecoveryController } from './lib/document-recovery-controller';
  import { layout } from './lib/layout-policy.svelte';
  import { editsOnOpenFor } from './lib/layout-policy';
  import DocumentSurface from './components/DocumentSurface.svelte';
  import UpdateBanner from './components/UpdateBanner.svelte';
  import Toast from './components/Toast.svelte';
  import DropOverlay from './components/DropOverlay.svelte';
  import { dropPromptFor, IDLE_DRAG, parseDragState, type DragState } from './lib/drop-state';
  import Icon from './components/Icon.svelte';
  import AppToolbar from './components/AppToolbar.svelte';
  import DocumentTabs from './components/DocumentTabs.svelte';
  import DocumentSwitcherSheet from './components/DocumentSwitcherSheet.svelte';
  import AppMenuDrawer, { type AppMenuActions, type AppMenuState } from './components/AppMenuDrawer.svelte';
  import type { DocumentView } from './lib/view-labels';
  import OutlineSheet from './components/OutlineSheet.svelte';
  import { BackGuard, windowBackGuardHost } from './lib/back-guard';
  import { sourceCaretForVisualText } from './lib/markdown-view-dom';
  import { carryOffset, outermostBlockEnd, type InsertPlace, type PickedImage } from './lib/insert-place';
  import { pressActionFor } from './lib/long-press';
  import { isAndroidWebview, setImmersive } from './lib/android-chrome';
  import RecentDocuments from './components/RecentDocuments.svelte';
  import ReaderShortcuts from './components/ReaderShortcuts.svelte';
  import QuickOpen from './components/QuickOpen.svelte';
  import { buildQuickOpenItems, libraryPathKey, welcomeRecents, workspaceFilePath, type QuickOpenItem } from './lib/library';
  import { library, reopenLastWorkspace } from './lib/library.svelte';
  import { armSilentResume } from './lib/reader-session';
  import ExternalLinkConfirm from './components/ExternalLinkConfirm.svelte';
  import { reader } from './lib/reader-state.svelte';
  import WorkspaceSidebar from './components/WorkspaceSidebar.svelte';
  import InspectorSidebar from './components/InspectorSidebar.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import FileMenu from './components/FileMenu.svelte';
  import { screenRotation } from './lib/screen-rotation.svelte';
  import { onBackButtonPress } from '@tauri-apps/api/app';
  import { showKeyboard, takeQuickNote } from './lib/ipc';
  import { exportSummary, FileActions, type ExportFormat, type ShareFormat } from './lib/file-actions.svelte';
  import CommandPalette from './components/CommandPalette.svelte';
  import SettingsModal from './components/SettingsModal.svelte';
  import AppDialogs from './components/AppDialogs.svelte';
  import MediaPreview from './components/MediaPreview.svelte';
  import ReaderFullscreenBar from './components/ReaderFullscreenBar.svelte';
  import { analyzeMarkdownAsync, applyIssueFix, mergeFilesystemIssues, mergeLocalIssues } from './lib/document-diagnostics';
  import { applyFormatting, applyFormattingAt, type EditResult, type FormatAction, type TextSelection } from './lib/formatting';
  import { applyHeadingLevel, insertImage, markdownLineEnding, type InsertKind } from './lib/inserts';
  import { parseImageObject, updateImageObject } from './lib/image-editor';
  import { parseReferenceOccurrence } from './lib/reference-editor';
  import {
    visualMapIdsForMatches,
    visualMapIdsForMappedId,
    visualMapIdsForSelection,
  } from './lib/find';
  import {
    acceptanceContext,
    isTauri,
    onAppEvent,
    openDocumentGrant,
    openWorkspaceDocument,
    openWorkspaceGrant,
    openLibrary,
    libraryTarget,
    beginShare,
    shareExported,
    printPage,
    readDocument,
    pickImportPath,
    pickImagePath,
    pickMarkdownPath,
    pickSavePath,
    pickWorkspacePath,
    issueRecentDocumentGrant,
    resumeLastDocumentGrant,
    setResumeDocument,
    validateRecentDocumentPaths,
    openDocumentLink,
    renderSource,
    lintDocumentReferences,
    saveClipboardImage,
    copyDroppedImage,
    copySelectedImage,
    commitStagedAsset,
    discardStagedAsset,
    inspectDroppedImage,
    linkDroppedImage,
    discardDroppedImage,
    consolidateReferencedImages as consolidateImages,
    saveDocument,
    saveDocumentAs,
    saveRecovery,
    clearRecovery as clearNativeRecovery,
    completeShutdown,
    validateReferenceEdit,
    listRecovery,
    restoreRecovery,
    discardRecovery,
    searchWorkspace,
    startupPaths,
    closeDocument,
    createUntitledDocument,
    inspectDocument,
    adoptDiskRevision,
    refreshWorkspace,
    requestDefaultMarkdownApp,
    revealAsset,
    exportTextpack,
    pickExportPath,
    writeTextExport,
    setWindowTitle,
    keepVersion,
    getRecentPreviews,
    type DocumentPreview,
  } from './lib/ipc';
  import { windowTitleFor } from './lib/window-title';
  import type { BundleReport, CompatibilityTarget, FileNode, Issue, LinkInfo, PathGrant, RenderedSource, SearchResult, SourceMap, ViewMode, WorkspaceInfo, MarkdownProfile } from './lib/types';
  import { htmlToMarkdown } from './lib/clipboard';
  import { importFile, openGoogleLink, type ImportHost } from './lib/convert';
  import { applySourceDocumentChanges, type SourceDocumentChange } from './lib/source-sync';
  import { isUntitledDocumentId, lineEndAt, originalSaveMessage, untitledFileName, type OriginalOutcome, openWithFailureMessage } from './lib/app-utils';
  import { renderedSelectionForSource, sourceSelectionMapResolution } from './lib/selection-bridge';
  import { buildSourceSelectionIndex, type SourceSelectionIndex } from './lib/source-selection-index';
  import { sourceContextTargetAtPosition, sourceMapIdAtPosition, type SourceContextTarget } from './lib/source-context';
  import { mappedSpanForId, utf8ByteOffsetToUtf16, sourceSelectionForSpan } from './lib/source-map';
  import { spansOfKinds } from './lib/span-table';
  import { applyMappedSourcePatch, applySourcePatches, isValidSourceRange, replaceExpectedText } from './lib/source-patch';
  import {
    mappingSourceFor,
    sourceMapIsCurrentFor,
  } from './lib/document-revision';
  import {
    applyTabSourceUpdate,
    tabDirtyAfterSourceChange,
  } from './lib/document-tab-revision';
  import {
    cacheRenderedSnapshot as cacheRenderedSnapshotInCache,
    renderedSnapshotFor as renderedSnapshotForCache,
    restoreRenderedSnapshot as restoreRenderedSnapshotInCache,
  } from './lib/rendered-snapshot-cache';
  import { editGfmTable, editGfmTableCell, tableSelectionContext, type TableEditAction } from './lib/table-edit';
  import { deleteMappedBlock, isMovableRootBlockKind, mappedBlockMoveTargets, moveMappedBlock, type BlockMovePosition } from './lib/block-move';
  import { fencedCodeBody } from './lib/fence';
  import { insertSlashCommand, slashCommandAvailable, slashCommandInsertKind, type SlashCommand } from './lib/slash';
  import { diagramInsertAvailable, diagramInsertUnavailableMessage } from './lib/markdown-profile';
  import { appendSourceHistory, boundSourceHistory, type SourceHistoryEntry } from './lib/source-history';
  import { persistRecentDocumentPaths, readAssetFolderSetting, readCompatibilityTarget, readEditingEnabledSetting, readRecentDocumentPaths } from './lib/app-settings';
  import { compatibilityStatus, issuesForCompatibilityTarget } from './lib/compatibility';
  import { PROJECT_GITHUB_URL } from './lib/project-links';
  import { isPrivateImportPath, normalizeRecentDocumentPaths, recentDocumentName, recentDocumentSummary, relocateRecentDocuments, rememberRecentDocument, removeRecentDocumentPath } from './lib/recent-documents';
  import { contextCopyText } from './lib/context-copy';
  import { planAssetDrop } from './lib/asset-drop';
  import type { MediaPreview as MediaPreviewData } from './lib/media-preview';
  import { performanceCount, performanceSpan } from './lib/performance';
  import { createRenderController } from './lib/render-controller';
  import { invokeErrorMessage, parseInvokeError } from './lib/invoke-error';
  import { rawTopSourceOffset, renderedTopSourceOffset, revealRawSourceOffset, revealRenderedSourceOffset, type SourceSpanLookup } from './lib/raw-view-position';
  import { formatVersionLabel, getAppVersion } from './lib/updater';
  import {
    asOpenTab,
    type Tab as DocumentTab,
    currentPatchHash,
    mappedSelectionFor,
    type AssetDropEvent,
    type ContextMenuState,
    type PendingAssetDrop,
    type RenderedSnapshot,
    type RightPanel,
    type RibbonTab,
  } from './lib/app-shell';
  import { createCommandRegistry, type AppCommand, type CommandInvocation } from './lib/command-registry';
  import {
    clampMenuPosition,
    contextMenuElement,
    focusElementById,
    headingElements,
    mappedElementAtPoint,
    mappedElementById,
    mappedElementFor,
    renderedPaneElement,
    sourcePaneElement,
  } from './lib/app-dom';
  import { createSplitScrollLink } from './lib/split-scroll-link';
  import { splitLink } from './lib/split-link.svelte';
  import { openExternalUrl, scrollIntoViewRespectingMotion, writeClipboardText } from './lib/app-platform';
  import { AppDialogState, provideAppDialogs, type AppDialogActions } from './lib/app-dialogs.svelte';
  import { provideDialogStack } from './lib/dialog-stack.svelte';
  import { provideAppSettings } from './lib/app-settings.svelte';
  import { provideDocumentStore } from './lib/document-store.svelte';
  import { STATUS_READY, StatusLine } from './lib/status-line.svelte';
  import { toastFor } from './lib/status-message';
  import { ShellSelection } from './lib/shell-selection.svelte';
  import { ViewState } from './lib/view-state.svelte';
  import { FindState } from './lib/find-state.svelte';
  import { BacklinksController } from './lib/backlinks.svelte';
  import { DeferredDocumentMetrics } from './lib/deferred-metrics.svelte';
  import { UpdaterController } from './lib/app-updater.svelte';
  import { DocumentLoadingController } from './lib/document-loading-controller.svelte';
  import { createPace } from './lib/cooperative';
  import { MOUNT_PROGRESS_EVENT, type MountProgress } from './lib/large-document-mount';
  import { DocumentOpener } from './lib/document-opener';
  import { mergeRecentDocuments, runAppStartup } from './lib/app-startup';
  import type { DocumentSurfaceActions, DocumentSurfaceModel } from './lib/document-surface';

  // ---------------------------------------------------------------------------
  // Shared state lives in focused modules (src/lib/*.svelte.ts) and is provided
  // through context, so extracted components read the same instances this
  // shell mutates. This file keeps orchestration: what happens when the user
  // acts, never where the state is stored.
  // ---------------------------------------------------------------------------
  const store = provideDocumentStore();
  const settings = provideAppSettings();
  const dialogs = provideAppDialogs(new AppDialogState(provideDialogStack()));
  const status = new StatusLine();
  /** Desktop toast: news-worthy status messages float above the status bar (the phone has its own snackbar). */
  const toastShown = $derived(toastFor(status.message) !== null);
  const shell = new ShellSelection();
  const view = new ViewState(settings.startupView, () => settings.editing, () => layout.compact);
  const find = new FindState(() => store.active?.source);
  const backlinks = new BacklinksController();
  const metrics = new DeferredDocumentMetrics();

  let workspace = $state<WorkspaceInfo | null>(null);
  let active = $derived(store.active);
  // Read-only names for module state the rest of this file reads constantly.
  let markdownProfile = $derived(settings.profile);
  let compatibilityTarget = $derived(settings.compatibilityTarget);
  let remoteImagesEnabled = $derived(settings.remoteImages);
  let spellcheckEnabled = $derived(settings.spellcheck);
  let assetFolder = $derived(settings.assetFolder);
  let scanDepth = $derived(settings.scanDepth);
  let editing = $derived(settings.editing);
  let mode = $derived(view.mode);
  let writing = $derived(view.writing);
  let sourceEditorMounted = $derived(view.sourceEditorMounted);
  let renderedViewVisible = $derived(view.renderedViewVisible);
  let sourceViewVisible = $derived(view.sourceViewVisible);
  let effectiveViewMode = $derived(view.effectiveMode);
  let splitViewVisible = $derived(view.splitViewVisible);
  const spellcheckLocale = settings.spellcheckLocale;
  let consolidatingAssets = $state(false);
  let leftCollapsed = $state(true);
  let rightCollapsed = $state(true);
  // Phone sheets (only ever opened when the layout uses drawers).
  let appMenuOpen = $state(false);
  let outlineSheetOpen = $state(false);
  let documentSwitcherOpen = $state(false);
  let readerFullscreen = $state(false);
  let readerFullscreenReturnState: ReturnType<typeof view.snapshot> | null = null;
  let readerFullscreenReturnFocus: HTMLElement | null = null;
  let mediaPreview = $state<MediaPreviewData | null>(null);
  let leftPanel = $state<'files' | 'search'>('files');
  let rightPanel = $state<RightPanel>('outline');
  let issueFilter = $state<'all' | 'compatibility'>('all');
  let searchQuery = $state('');
  let searchResults = $state<SearchResult[]>([]);
  let backlinksVersion = $state(0);
  let recentDocuments = $state<string[]>([]);
  let openingRecentPath = $state<string | undefined>();
  let appVersion = $state('…');
  let showWelcome = $state(true);
  let searchTimer: number | undefined;
  const SOURCE_RENDER_DEBOUNCE_MS = 32;
  const FAST_RENDER_SOURCE_BYTES = 48_000;
  let paletteQuery = $state('');
  let paletteIndex = $state(0);
  let contextMenu = $state<ContextMenuState | null>(null);
  let contextMenuReturnFocus = $state<HTMLElement | undefined>();
  let ribbonFocusTab = $state<RibbonTab | undefined>();
  let workspaceLoading = $state(false);
  let quickOpenOpen = $state(false);
  let treeScanning = $state(false);
  let activeHeadingSlug = $state<string | undefined>();
  // History actions replace the rendered DOM immediately. Normal typing does
  // not change this token, so the expensive view remount remains out of the
  // keystroke path.
  let previewError = $state<string | undefined>();
  let EditorRibbon = $state<typeof import('./components/EditorRibbon.svelte').default>();
  let ribbonLoading = false;
  let insertDialogRequest = $state<{ kind: InsertKind; token: number } | null>(null);
  let insertDialogToken = 0;
  // Workspace scans and searches can outlive the UI action that started them.
  // These generations make the latest user intent the only one allowed to
  // publish a result into the current shell (document opens are guarded by
  // DocumentOpener).
  let workspaceOperationGeneration = 0;
  let searchGeneration = 0;
  const filesystemLintTimers = new Map<string, number>();
  const FILESYSTEM_LINT_IDLE_MS = 450;
  const localDiagnosticTimers = new Map<string, number>();
  const localDiagnosticKeys = new Map<string, string>();
  const localDiagnosticsByTab = new Map<string, Issue[]>();
  let localDiagnosticsVersion = $state(0);
  const LOCAL_DIAGNOSTIC_IDLE_MS = 320;
  const sourceHistory = new Map<string, SourceHistoryEntry[]>();
  const sourceRedoHistory = new Map<string, SourceHistoryEntry[]>();
  const renderedSnapshots = new Map<string, RenderedSnapshot[]>();
  const MAX_RENDERED_SNAPSHOTS_PER_TAB = 6;
  const MAX_RENDERED_SNAPSHOT_HTML_CHARS = 8 * 1024 * 1024;
  const externalChangeGenerations = new Map<string, number>();
  const pendingSaves = new Map<string, Promise<boolean>>();
  const pendingSaveAs = new Map<string, Promise<void>>();
  const recoveryController = new DocumentRecoveryController({
    read: (id) => store.get(id),
    save: (tab) => isTauri ? saveRecovery(tab.id, tab.source, tab.revision) : Promise.resolve(),
    clear: (id) => isTauri ? clearNativeRecovery(id) : Promise.resolve(),
    onError: (error) => { dialogs.recoveryError = `Recovery snapshot failed: ${invokeErrorMessage(error)}`; },
  });
  /** This document saves itself: it has a place on disk and nothing stands in the way. */
  function savesItself(tab: DocumentTab): boolean {
    return isTauri && settings.autosave && !isUntitledDocumentId(tab.id) && !autosaveHeld.has(tab.id) && dialogs.conflict?.tabId !== tab.id;
  }

  const autosaveHeld = new SvelteSet<string>();
  const autosave = new Autosave({
    ready: (id) => {
      const tab = store.get(id);
      return Boolean(tab?.dirty && savesItself(tab));
    },
    save: async (id) => {
      const saved = await saveTab(id, true);
      if (!saved) autosaveHeld.add(id);
      return saved;
    },
  });
  /** Unsaved work the user has to know about. */
  const needsSaving = (tab: DocumentTab): boolean => tab.dirty && !savesItself(tab);

  function flushAutosave(): Promise<void> {
    return autosave.flushAll(store.tabs.map((tab) => tab.id));
  }

  function clearRecovery(id: string) {
    return recoveryController.clear(id).catch((error) => {
      dialogs.recoveryError = `Could not clear recovery: ${invokeErrorMessage(error)}`;
    });
  }

  const loading = new DocumentLoadingController({
    renderedViewVisible: () => renderedViewVisible,
    activeDocumentId: () => active?.id,
  });

  const updater = new UpdaterController({
    setStatus: (message) => { status.message = message; },
    showAbout: () => { dialogs.about = true; },
    hideAbout: () => { dialogs.about = false; },
    dirtyTabIds: () => store.tabs.filter((tab) => tab.dirty).map((tab) => tab.id),
    settleSaves: async () => { await Promise.all([...pendingSaves.values(), ...pendingSaveAs.values()]); },
    nextTick: () => tick(),
    drainRecovery: (tabIds) => recoveryController.drain(tabIds),
  });

  // One pipeline for every "open a document" entry point (picker, startup,
  // Open Recent, tree, search, link, New Document).
  const opener = new DocumentOpener({
    tabs: store,
    loading,
    setStatus: (message) => { status.message = message; },
    clearPaneSelection: () => shell.clear(),
    cacheSnapshot: (tabId, source, rendered) => cacheRenderedSnapshot(tabId, source, rendered),
    beforeCommit: (_document, { enterEditing }) => {
      // Decide read/edit before the document becomes active so Back never sees a phantom edit layer.
      if (!enterEditing && !editsOnOpenFor(layout.kind, settings.openIn)) settings.editing = false;
    },
    afterCommit: (document, { enterEditing, track }) => {
      showWelcome = false;
      // Reader-first: documents open to the rendered reader unless Settings says "Editing view"
      // (and the window is roomy); a new document asks for editing explicitly.
      if (enterEditing) {
        settings.editing = true;
        // A new document is there to be written in: the caret waits after its title, or at the top.
        const title = /^#+ [^\r\n]*/.exec(document.source)?.[0].length ?? 0;
        shell.caretRequest = { from: title, to: title };
      }
      else if (!editsOnOpenFor(layout.kind, settings.openIn)) settings.editing = false;
      else settings.editing = true;
      if (track) {
        rememberOpenedDocument(document.meta.path);
        scheduleFilesystemLintRefresh(document.id);
      }
    },
  });

  $effect(() => {
    if (!(editing || (!phoneShell && (mode === 'source' || mode === 'split'))) || EditorRibbon || ribbonLoading) return;
    ribbonLoading = true;
    void import('./components/EditorRibbon.svelte').then((module) => {
      EditorRibbon = module.default;
    }).catch(() => {
      status.message = 'Editor controls could not load. Turn editing off and on to retry.';
    }).finally(() => { ribbonLoading = false; });
  });

  async function requestShutdown() {
    if (dialogs.shutdownConfirm || dialogs.shutdownBusy || updater.installing) return;
    await tick();
    dialogs.shutdownError = undefined;
    await flushAutosave();
    if (store.tabs.some((tab) => tab.dirty) || pendingSaves.size || pendingSaveAs.size) {
      dialogs.shutdownConfirm = true;
    } else { await finishShutdown('recover'); }
  }

  async function finishShutdown(choice: 'save' | 'recover') {
    if (dialogs.shutdownBusy) return;
    dialogs.shutdownBusy = true;
    dialogs.shutdownError = undefined;
    try {
      await Promise.all([...pendingSaves.values(), ...pendingSaveAs.values()]);
      if (choice === 'save') {
        for (const tab of store.tabs.filter((tab) => tab.dirty)) {
          selectTab(tab.id);
          await saveActive();
          if (store.tabs.some((current) => current.id === tab.id && current.dirty)) {
            throw new Error('Save was cancelled or could not complete. Your edits remain open.');
          }
        }
      }
      await recoveryController.drain(store.tabs.map((tab) => tab.id));
      await completeShutdown();
    } catch (error) {
      dialogs.shutdownError = invokeErrorMessage(error);
      dialogs.shutdownConfirm = !dialogs.conflict;
      if (!dialogs.conflict) dialogs.recoveryError = dialogs.shutdownError;
    } finally { dialogs.shutdownBusy = false; }
  }

  async function retryRecovery() {
    try {
      await recoveryController.drain(store.tabs.map((tab) => tab.id));
      dialogs.recoveryError = undefined;
    } catch (error) { dialogs.recoveryError = invokeErrorMessage(error); }
  }
  let cachedSourceSelection: { source: string; sourceMap: SourceMap; index: SourceSelectionIndex } | undefined;
  const renderController = createRenderController({
    getTabs: () => store.tabs,
    setTabs: (nextTabs) => { store.setAll(nextTabs); },
    getActiveId: () => store.activeId,
    getProfile: () => settings.profile,
    getCompatibilityTarget: () => settings.compatibilityTarget,
    renderSource,
    cacheSnapshot: cacheRenderedSnapshot,
    scheduleFilesystemLintRefresh,
    scheduleRecoverySnapshot,
    setStatusMessage: (message) => {
      status.message = message;
      if (message.startsWith('Preview refresh failed')) previewError = message;
    },
  });

  async function retryPreview() {
    if (!active) return;
    const id = active.id;
    previewError = undefined;
    await renderController.rerender(id, active.source, markdownProfile);
  }

  function handleRenderedMapReady(): void {
    loading.renderedMapReady();
    void revealFindMatch();
  }
  function cacheRenderedSnapshot(tabId: string, source: string, rendered: RenderedSource) {
    cacheRenderedSnapshotInCache(
      renderedSnapshots,
      tabId,
      source,
      rendered,
      markdownProfile,
      compatibilityTarget,
      {
        maxSnapshotsPerTab: MAX_RENDERED_SNAPSHOTS_PER_TAB,
        maxHtmlChars: MAX_RENDERED_SNAPSHOT_HTML_CHARS,
      },
    );
  }

  function renderedSnapshotFor(tabId: string, source: string): RenderedSnapshot | undefined {
    return renderedSnapshotForCache(renderedSnapshots, tabId, source, markdownProfile, compatibilityTarget);
  }

  function restoreRenderedSnapshot(tabId: string, snapshot: RenderedSnapshot | undefined): boolean {
    if (!snapshot) return false;
    store.tabs = restoreRenderedSnapshotInCache(store.tabs, tabId, snapshot);
    return true;
  }

  function workspaceMarkdownPaths(node: FileNode): string[] {
    if (node.isDirectory) return node.children.flatMap(workspaceMarkdownPaths);
    return /\.(?:md|markdown|mdown|mkdown)$/i.test(node.relativePath) ? [node.relativePath] : [];
  }
  let completionPaths = $derived(workspace ? workspaceMarkdownPaths(workspace.root) : []);
  let activeMapping = $derived(active ? mappingSourceFor(active) : null);
  function sourceSelectionIndexFor(source: string, sourceMap: SourceMap, sourceHash: string): SourceSelectionIndex {
    if (!cachedSourceSelection
      || cachedSourceSelection.source !== source
      || cachedSourceSelection.sourceMap !== sourceMap) {
      cachedSourceSelection = {
        source,
        sourceMap,
        index: buildSourceSelectionIndex(source, sourceMap, sourceHash),
      };
    }
    return cachedSourceSelection.index;
  }
  let activeSourceSelectionIndex = $derived(active && activeMapping
    ? sourceSelectionIndexFor(activeMapping.source, activeMapping.sourceMap, activeMapping.sourceHash)
    : undefined);
  // A rendered revision is usable only after its source/map pair has been
  // accepted. During a source edit, keep the last valid preview visible but
  // make its controls inert until the replacement map is mounted. This avoids
  // stale delete/move actions targeting the previous source revision while a
  // large document is being rendered in the worker and mounted in chunks.
  let renderedViewBusy = $derived(Boolean(
    active
      && (active.source !== active.renderedSource || active.sourceMap.version !== 1),
  ));
  let activeIssues = $derived.by(() => {
    void localDiagnosticsVersion;
    return active
      ? mergeLocalIssues(active.issues, localDiagnosticsByTab.get(active.id) ?? [])
      : [];
  });
  let activeCompatibilityIssues = $derived(active
    ? issuesForCompatibilityTarget(activeIssues, compatibilityTarget)
    : []);
  let compatibilitySummary = $derived(compatibilityStatus(activeCompatibilityIssues, compatibilityTarget));
  let visibleIssues = $derived(active
    ? issueFilter === 'compatibility' ? activeCompatibilityIssues : activeIssues
    : []);
  let findMapIds = $derived(active && activeMapping && find.activeMatch
    ? visualMapIdsForMatches(
      activeMapping.source,
      activeMapping.sourceMap,
      find.matches,
      activeMapping.sourceHash,
      activeSourceSelectionIndex,
    )
    : []);
  let activeFindMapIds = $derived(active && activeMapping && find.activeMatch
    ? visualMapIdsForMatches(
      activeMapping.source,
      activeMapping.sourceMap,
      find.matches.slice(find.activeIndex, find.activeIndex + 1),
      activeMapping.sourceHash,
      activeSourceSelectionIndex,
    )
    : []);
  let hoveredMapIds = $derived.by(() => {
    if (!active || !activeMapping || !shell.hoveredMapId) return [];
    const related = visualMapIdsForMappedId(
      activeMapping.source,
      activeMapping.sourceMap,
      shell.hoveredMapId,
      activeMapping.sourceHash,
      activeSourceSelectionIndex,
    );
    return related.length ? related : [shell.hoveredMapId];
  });
  let selectedMapIds = $derived.by(() => {
    if (!active || !activeMapping) return [];
    const sourceSelection = shell.selectedVisual
      ?? (shell.sourceActive && shell.editor.from < shell.editor.to ? shell.editor : null);
    if (!sourceSelection) return shell.selectedMapId ? [shell.selectedMapId] : [];
    if (!sourceMapIsCurrentFor(active) && !shell.selectedVisual) return shell.selectedMapId ? [shell.selectedMapId] : [];
    const selectedSourceMapIds = visualMapIdsForSelection(
      activeMapping.source,
      activeMapping.sourceMap,
      sourceSelection,
      activeMapping.sourceHash,
      activeSourceSelectionIndex,
    );
    return selectedSourceMapIds.length
      ? selectedSourceMapIds
      : shell.selectedVisual && shell.selectedMapId
        ? visualMapIdsForMappedId(
          activeMapping.source,
          activeMapping.sourceMap,
          shell.selectedMapId,
          activeMapping.sourceHash,
          activeSourceSelectionIndex,
        )
      : shell.selectedMapId
        ? [shell.selectedMapId]
        : [];
  });
  let hoveredSourceSelection = $derived(active && shell.hoveredMapId
    ? activeSourceSelectionIndex?.byMapId.get(shell.hoveredMapId) ?? null
    : null);
  let selectedSpan = $derived(active && shell.selectedMapId
    ? activeSourceSelectionIndex?.spansByMapId.get(shell.selectedMapId)
    : undefined);
  let selectedBlockMoveTargets = $derived(active && activeMapping && selectedSpan && isMovableRootBlockKind(selectedSpan.kind)
    ? mappedBlockMoveTargets(activeMapping.source, activeMapping.sourceMap, selectedSpan.mapId, activeSourceSelectionIndex)
    : { up: null, down: null });
  let selectedBlockMoveUpTarget = $derived(selectedBlockMoveTargets.up);
  let selectedBlockMoveDownTarget = $derived(selectedBlockMoveTargets.down);
  let selectedBlockSelection = $derived(active && selectedSpan
    ? activeSourceSelectionIndex?.byMapId.get(selectedSpan.mapId) ?? null
    : null);
  let contextSpan = $derived(active && contextMenu?.mapId
    ? activeSourceSelectionIndex?.spansByMapId.get(contextMenu.mapId)
    : undefined);
  let selectedTableContext = $derived(active && activeMapping && shell.selectedMapId
    ? tableSelectionContext(activeMapping.source, activeMapping.sourceMap, shell.selectedMapId, activeSourceSelectionIndex)
    : null);
  let selectedTableSpan = $derived(selectedTableContext?.table);
  let selectedTableSelection = $derived(selectedTableContext?.tableSelection ?? null);
  let selectedTableRowIndex = $derived(selectedTableContext?.rowIndex);
  let selectedTableColumnIndex = $derived(selectedTableContext?.columnIndex);
  let selectedTableBodyRowCount = $derived(selectedTableContext?.bodyRowCount);
  let selectedTableColumnCount = $derived(selectedTableContext?.columnCount);
  // Only selections originating in the rendered pane (or Find) should be
  // pushed into CodeMirror. Source-originated selections must not be replaced
  // by the whole containing block on the next reactive update.
  let externalSourceSelection = $derived(find.activeMatch
    ?? shell.selectedVisual
    ?? (shell.sourceActive && shell.editor.from < shell.editor.to ? shell.editor : null));
  // The rendered pane only shows what did not start there: a Find match or a selection made in Raw. A
  // selection made in the rendered pane is already the native one there.
  let renderedMirrorSelection = $derived(find.activeMatch
    ?? (shell.sourceActive && shell.editor.from < shell.editor.to ? shell.editor : null));
  // What the rendered pane selected, shown in the Raw pane as the other pane's copy (mirror colour). Find
  // paints its own markers and a selection made in Raw is already the native one, so neither is mirrored.
  let mirrorSourceSelection = $derived(!find.activeMatch && !shell.sourceActive && shell.selectedVisual
    && shell.selectedVisual.from < shell.selectedVisual.to ? shell.selectedVisual : null);
  // ---------------------------------------------------------------------------
  // Commands: one table feeds the palette, the native menu (`menu-action`
  // events; ids come from src-tauri/src/lib.rs) and the keyboard shortcuts.
  // ---------------------------------------------------------------------------
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(`${navigator.platform} ${navigator.userAgent}`);

  /** Undo/redo act on Markdown source history only outside dialogs and plain text fields. */
  function sourceHistoryContext(event: KeyboardEvent): boolean {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const textEditingTarget = target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor');
    const dialogTarget = target?.closest('[role="dialog"], [role="alertdialog"]');
    return Boolean(active && !dialogTarget
      && (target?.closest('.cm-editor') || (!textEditingTarget && (editing || mode !== 'source'))));
  }

  function runHistoryShortcut(_event: KeyboardEvent, direction: 'undo' | 'redo') {
    if (direction === 'redo') redoSourceChange();
    else undoSourceChange();
  }

  const commands: AppCommand[] = [
    { id: 'new-document', title: 'New Document', menu: true, palette: true, shortcut: 'Mod+N', run: () => newDocument() },
    { id: 'new-from-template', title: 'New from Template…', menu: true, palette: true, shortcut: 'Mod+Shift+N', run: () => newFromTemplate() },
    { id: 'quick-note', title: 'Quick Note', menu: true, palette: true, shortcut: 'Mod+Shift+M', run: () => void quickNote() },
    { id: 'library', title: 'Library', menu: true, palette: true, shortcut: 'Mod+Shift+L', run: () => void showLibrary() },
    { id: 'open-file', title: 'Open File', menu: true, palette: true, shortcut: 'Mod+O', run: () => openFile() },
    { id: 'open-recent', title: 'Open Recent', menu: true, palette: true, run: () => openRecentDialog() },
    { id: 'open-folder', title: 'Open Folder', menu: true, palette: true, when: () => !phoneShell, run: () => openFolder() },
    { id: 'open-cloud', title: 'Open from Cloud Storage…', menu: true, palette: true, when: () => !phoneShell, run: () => fileActions.openCloud() },
    { id: 'quick-open', title: 'Search Documents and Commands', menu: true, shortcut: ['Mod+K', 'Mod+P'], run: () => { quickOpenOpen = true; } },
    { id: 'show-files', title: 'Show Files', palette: true, run: () => revealFiles() },
    { id: 'pin-document', title: 'Pin or Unpin Current Document', palette: true, when: () => Boolean(active?.meta.path), run: () => void togglePinCurrentDocument() },
    { id: 'toggle-editing', title: 'Write or Read', palette: true, shortcut: 'Mod+E', when: () => Boolean(active), run: () => toggleEditing() },
    { id: 'toggle-left', title: 'Show or Hide Files', menu: true, palette: true, when: () => !phoneShell, run: () => { setLeftCollapsed(!leftCollapsed); } },
    { id: 'toggle-right', title: 'Show or Hide Outline', menu: true, palette: true, when: () => !phoneShell, run: () => { setRightCollapsed(!rightCollapsed); } },
    { id: 'mode-rendered', title: 'Read', menu: true, palette: true, when: () => Boolean(active), run: () => { setDocumentView('read'); } },
    { id: 'mode-source', title: 'Raw Markdown', menu: true, palette: true, when: () => Boolean(active), run: () => { setViewMode('source'); } },
    { id: 'mode-split', title: 'Split View', menu: true, palette: true, when: () => Boolean(active) && layout.splitAllowed, run: () => { setViewMode('split'); } },
    { id: 'focus-reader', title: 'Full Screen', palette: true, shortcut: 'F11', when: () => Boolean(active), run: () => toggleReaderFullscreen() },
    { id: 'save', title: 'Save Document', menu: true, palette: true, shortcut: 'Mod+S', when: () => Boolean(active), run: () => saveActive() },
    { id: 'save-as', title: 'Save As…', menu: true, palette: true, shortcut: 'Mod+Shift+S', when: () => Boolean(active), run: () => saveActiveAs() },
    { id: 'export', title: 'Export for Offline Use…', menu: true, palette: true, shortcut: 'Mod+Shift+E', when: () => Boolean(active), run: () => openExport() },
    { id: 'reload', title: 'Reload from Disk', menu: true, palette: true, when: () => Boolean(active), run: () => requestReloadActive() },
    { id: 'find', title: 'Find in Document', palette: true, shortcut: 'Mod+F', when: () => Boolean(active), run: () => openFind() },
    { id: 'collapse-sections', title: 'Collapse All Sections', palette: true, when: () => reader.canFold && !editing, run: () => reader.collapseAll() },
    { id: 'expand-sections', title: 'Expand All Sections', palette: true, when: () => reader.canFold && !editing, run: () => reader.expandAll() },
    { id: 'reader-shortcuts', title: 'Keyboard Shortcuts', palette: true, when: () => !phoneShell, run: () => { reader.shortcutsOpen = true; } },
    { id: 'check-links', title: 'Check Links', menu: true, palette: true, when: () => Boolean(active), run: () => revealIssues('all') },
    { id: 'settings', title: 'Settings', menu: true, palette: true, run: () => { dialogs.settings = true; } },
    { id: 'check-for-updates', title: 'Check for updates', menu: true, palette: true, run: () => updater.check({ manual: true }) },
    { id: 'import-html', title: 'Import a Web Page (HTML)', palette: true, when: () => isTauri, run: () => importDocument('html') },
    { id: 'import-docx', title: 'Import a Word Document', palette: true, when: () => isTauri, run: () => importDocument('docx') },
    { id: 'backup', title: 'Backup and Sync…', menu: true, palette: true, when: () => isTauri, run: () => void showBackup() },
    { id: 'open-google-link', title: 'Open a Google Docs Link…', menu: true, palette: true, when: () => isTauri, run: () => openGoogleLink(importHost) },
    { id: 'insert-mermaid', title: 'Insert Diagram', palette: true, when: () => Boolean(active), run: () => insertBlock('mermaid') },
    { id: 'insert-graphviz', title: 'Insert Graphviz Diagram', palette: true, when: () => Boolean(active), run: () => insertBlock('dot') },
    { id: 'insert-math', title: 'Insert Formula', palette: true, when: () => Boolean(active), run: () => insertBlock('math') },
    // Menu and keyboard only.
    { id: 'command-palette', title: 'Command Palette', menu: true, shortcut: 'Mod+Shift+P', run: () => openPalette() },
    { id: 'back', title: 'Back', menu: true, shortcut: 'Alt+ArrowLeft', run: () => goBack() },
    { id: 'forward', title: 'Forward', menu: true, shortcut: 'Alt+ArrowRight', run: () => goForward() },
    { id: 'go-heading', title: 'Go to Heading', menu: true, run: () => revealInspect('outline') },
    { id: 'reindex', title: 'Refresh Files', menu: true, run: () => { if (workspace) void changeScanDepth(scanDepth); } },
    { id: 'about', title: 'About Deltos Slate', menu: true, run: () => { dialogs.about = true; } },
    { id: 'print', title: 'Print', menu: true, run: () => void printDocument() },
    { id: 'copy', title: 'Copy', menu: true, run: () => copySelection() },
    // Clipboard commands that act on the focused control have no async
    // Clipboard API equivalent that preserves the native selection semantics.
    { id: 'cut', title: 'Cut', menu: true, run: () => { document.execCommand('cut'); } },
    { id: 'paste', title: 'Paste', menu: true, run: () => { document.execCommand('paste'); } },
    { id: 'select-all', title: 'Select All', menu: true, run: () => { document.execCommand('selectAll'); } },
    {
      id: 'undo', title: 'Undo', menu: true, shortcut: 'Mod+Z',
      when: ({ source, event }) => source !== 'keyboard' || (event !== undefined && sourceHistoryContext(event)),
      run: ({ source, event }) => (source === 'keyboard' && event ? runHistoryShortcut(event, 'undo') : undoFromMenu()),
    },
    {
      id: 'redo', title: 'Redo', menu: true, shortcut: ['Mod+Shift+Z', 'Mod+Y'],
      when: ({ source, event }) => source !== 'keyboard' || (event !== undefined && sourceHistoryContext(event)),
      run: ({ source, event }) => (source === 'keyboard' && event ? runHistoryShortcut(event, 'redo') : redoFromMenu()),
    },
    { id: 'toggle-split', title: 'Split View On or Off', shortcut: 'Mod+Alt+S', when: () => Boolean(active) && layout.splitAllowed, run: () => { setViewMode(mode === 'split' ? 'rendered' : 'split'); } },
    { id: 'versions', title: 'Earlier Versions…', palette: true, when: () => hasVersions, run: () => showVersions() },
    { id: 'tour', title: 'See What a Document Can Do', palette: true, run: () => newDocument(TOUR) },
    {
      id: 'find-next', title: 'Find Next', shortcut: ['F3', 'Shift+F3'],
      run: ({ event }: CommandInvocation) => (find.show ? moveFindMatch(event?.shiftKey ? -1 : 1) : openFind()),
    },
    {
      id: 'context-menu', title: 'Open Context Menu', shortcut: ['ContextMenu', 'Shift+F10'],
      run: ({ event }: CommandInvocation) => { if (event) openKeyboardContextMenu(event); },
    },
  ];
  const registry = createCommandRegistry(commands);
  // The reader's single-key shortcuts call back into the shell for these two.
  reader.handlers = { find: () => openFind(), outline: () => revealInspect('outline') };
  $effect(() => { reader.keysEnabled = settings.readerKeys; });
  const platformEditShortcut = registry.shortcutLabel('toggle-editing', isMac);
  const platformPaletteShortcut = registry.shortcutLabel('quick-open', isMac, 0);
  let filteredPaletteCommands = $derived(registry.paletteEntries(paletteQuery, isMac));

  // Preference changes persist from the settings store's own setters. What is
  // left here are reactions that need document state.
  const profileMismatchId = $derived(active && active.meta.profile !== settings.profile ? active.id : undefined);
  $effect(() => {
    const id = profileMismatchId;
    if (!id) return;
    untrack(() => {
      const tab = store.get(id);
      if (tab) void rerenderActiveDocument(tab.id, tab.source, settings.profile);
    });
  });

  const activeDocumentId = $derived(active?.id);
  $effect(() => {
    const request = {
      workspaceId: workspace?.id,
      documentId: activeDocumentId,
      panelVisible: rightPanel === 'backlinks',
      indexing: Boolean(workspace?.indexing),
      indexVersion: backlinksVersion,
      available: isTauri,
    };
    untrack(() => backlinks.load(request));
  });

  // Status-bar counts stay off the keystroke path (debounced for large files).
  const activeSource = $derived(active?.source);
  $effect(() => { metrics.request(activeSource); });

  // A drawer covers the document: close it once a document is chosen from it,
  // and when rotation or a resize turns the sidebars into drawers.
  $effect(() => {
    void active?.id;
    if (layout.sidebarsAreDrawers) closeDrawers();
  });

  $effect(() => {
    const current = active;
    if (!current) return;
    const renderedMapKey = current.renderedSource === current.source
      && current.sourceMap.version === 1
      ? current.sourceMap.sourceHash
      : '';
    scheduleLocalDiagnosticsRefresh(current.id, current.source, current.contentRevision, markdownProfile, renderedMapKey);
  });

  // Context-menu actions should return keyboard focus to the control that was
  // active before the menu opened. Pointer-only openings commonly have BODY
  // focused, so in that case there is intentionally no synthetic focus target.
  $effect(() => {
    const menuOpen = contextMenu !== null;
    const returnFocus = contextMenuReturnFocus;
    if (menuOpen || !returnFocus) return;
    contextMenuReturnFocus = undefined;
    if (returnFocus.isConnected) {
      void tick().then(() => {
        if (!contextMenu && returnFocus.isConnected) returnFocus.focus();
      });
    }
  });

  onMount(() => {
    const cleanup: (() => void)[] = [];
    let disposed = false;
    if (isTauri) {
      // After the start is over, so that it costs nothing and is not talked over.
      const backups = setTimeout(() => {
        void import('./lib/places')
          .then(async ({ attentionText, placesIpc }) => attentionText((await placesIpc.list()).places, Date.now()))
          .then((text) => { if (text && !disposed) status.message = text; })
          .catch(() => undefined);
      }, 5000);
      cleanup.push(() => clearTimeout(backups));
    }
    const handleMountProgress = (event: Event) => {
      const progress = (event as CustomEvent<MountProgress>).detail;
      if (progress.mountedBlocks > 0 && !progress.complete) loading.renderedFirstReveal();
    };
    window.addEventListener(MOUNT_PROGRESS_EVENT, handleMountProgress);
    cleanup.push(() => window.removeEventListener(MOUNT_PROGRESS_EVENT, handleMountProgress));
    const registerAppEvent = async <T>(
      name: string,
      handler: (payload: T) => void,
    ): Promise<boolean> => {
      if (disposed) return false;
      const dispose = await onAppEvent<T>(name, handler);
      if (disposed) {
        dispose();
        return false;
      }
      cleanup.push(dispose);
      return true;
    };
    const finishStartup = performanceSpan('app.startup');
    void runAppStartup({
      isNative: isTauri,
      isDisposed: () => disposed,
      // Listener registrations do not depend on each other.
      registerEvents: async () => {
        await Promise.all([
          registerAppEvent<PathGrant[]>('startup-paths', (grants) => void openStartupPaths(grants)),
          registerAppEvent<unknown>('drag-state', (payload) => { dragState = parseDragState(payload); }),
          registerAppEvent<{ grants: PathGrant[]; skipped: number }>('drop-open', (drop) => void openDroppedPaths(drop)),
          registerAppEvent<{ workspaceId: string; ok: boolean; indexing: boolean }>('workspace-indexed', (event) => {
            if (workspace?.id !== event.workspaceId) return;
            workspace = { ...workspace, indexing: event.indexing };
            backlinksVersion += 1;
            if (!event.indexing) {
              if (!event.ok) status.message = 'Search may be slower than usual';
              // On a phone this is background housekeeping, not news.
              else if (!workspace.library) status.message = 'Search is ready';
            }
          }),
          registerAppEvent<string>('open-with-failed', (message) => { status.message = openWithFailureMessage(message); }),
          registerAppEvent<string>('document-changed', (documentId) => {
            void handleExternalChange(documentId);
          }),
          registerAppEvent<WorkspaceInfo>('workspace-refreshed', (info) => {
            if (workspace?.id === info.id) workspace = { ...info, indexing: workspace.indexing };
          }),
          registerAppEvent<{ documentId: string; outcome: OriginalOutcome }>('original-saved', ({ documentId, outcome }) => {
            const message = originalSaveMessage(outcome, store.get(documentId)?.meta.fileName);
            // After "Saved", which reports the copy on this device.
            window.setTimeout(() => { status.message = message; }, 0);
          }),
          registerAppEvent<BundleReport>('textpack-saved', (report) => {
            // Save As already reported success; say what the bundle could not hold.
            if (report.skipped.length) window.setTimeout(() => { status.message = exportSummary(report); }, 0);
          }),
          registerAppEvent<string>('menu-action', (action) => void handleMenuAction(action)),
          registerAppEvent<null>('shutdown-request', () => void requestShutdown()),
          registerAppEvent<AssetDropEvent>('asset-drop', (event) => {
            void handleNativeAssetDrop(event.grants, event.position);
          }),
        ]);
      },
      readSettings: async () => {
        const [savedAssetFolder, savedCompatibilityTarget, savedRecentDocuments, savedEditingEnabled] = await Promise.all([
          readAssetFolderSetting(),
          readCompatibilityTarget(),
          readRecentDocumentPaths(),
          readEditingEnabledSetting(),
          library.load(),
          splitLink.load(),
        ]);
        return {
          assetFolder: savedAssetFolder,
          compatibilityTarget: savedCompatibilityTarget,
          recentDocuments: savedRecentDocuments,
          editingEnabled: savedEditingEnabled,
        };
      },
      applySettings: (saved) => { settings.applyNative(saved); },
      validateRecents: validateRecentDocumentPaths,
      applyRecents: (paths) => {
        recentDocuments = mergeRecentDocuments(recentDocuments, paths);
        persistRecentDocumentPaths(recentDocuments);
        // The welcome screen lists the recents itself; the sidebars stay collapsed until a document opens.
      },
      readVersion: getAppVersion,
      applyVersion: (version) => { appVersion = version; },
      startupPaths,
      openStartupPaths,
      reopenLastWorkspace: reopenRememberedWorkspace,
      resumeLastDocument: resumeRememberedDocument,
      runAcceptance: runAcceptanceIfEnabled,
      listRecovery,
      applyRecovery: (items) => {
        dialogs.recoveryItems = items;
        dialogs.selectedRecoveryId = items[0]?.documentId;
      },
      onNativeUnavailable: () => { status.message = 'This works in the installed app only'; },
      scheduleUpdateCheck: () => updater.scheduleAutomaticCheck(),
    }).finally(() => { finishStartup(); void loadLibrary().then(takeAskedNote); });
    window.addEventListener('deltos-new-note', takeAskedNote);
    return () => {
      window.removeEventListener('deltos-new-note', takeAskedNote);
      disposed = true;
      opener.cancelPending();
      updater.dispose();
      loading.dispose();
      metrics.dispose();
      status.dispose();
      autosave.dispose();
      recoveryController.dispose();
      renderController.dispose();
      filesystemLintTimers.forEach((timer) => window.clearTimeout(timer));
      filesystemLintTimers.clear();
      cleanup.forEach((dispose) => dispose());
    };
  });

  /**
   * The packaged-acceptance harness is large and only used by native smoke
   * runs. It is imported only after the native side confirms it is enabled, so
   * normal sessions never load it.
   */
  async function runAcceptanceIfEnabled() {
    const context = await acceptanceContext().catch(() => ({ enabled: false }));
    if (!context.enabled) return;
    const { runAcceptanceProbeIfEnabled } = await import('./lib/acceptance-app');
    await runAcceptanceProbeIfEnabled({
      isTauri,
      getActiveTab: () => store.get(store.activeId),
      waitForActiveTab: async (timeoutMs = 30_000) => {
        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
          const tab = store.get(store.activeId);
          if (tab?.source.includes('PACKAGED_VISUAL_PROBE')) return tab;
          await tick();
          await new Promise((resolve) => window.setTimeout(resolve, 50));
        }
        throw new Error('Timed out waiting for the acceptance fixture tab');
      },
      enableEditing: async () => {
        if (!editing) toggleEditing();
        await tick();
      },
      setViewMode: async (nextMode) => {
        setViewMode(nextMode);
        await tick();
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      },
      getStatusMessage: () => status.message,
      undoSourceChange,
      redoSourceChange,
      saveActive: async () => { await saveActive(); },
      reloadTab,
      openFind: async (query) => {
        find.query = query;
        openFind();
        await tick();
      },
      closeFind: async () => {
        closeFind();
        await tick();
      },
      getRenderedPane: renderedPaneElement,
      getEditorSelection: () => shell.editor,
      selectSourceRange: (from, to) => updateSelection(from, to),
    });
  }

  // Files dragged over the window: native code sends counts only, and one-use grants on the drop.
  let dragState = $state<DragState>(IDLE_DRAG);
  const dropPrompt = $derived(dropPromptFor(dragState));

  async function openDroppedPaths(drop: { grants: PathGrant[]; skipped: number }) {
    dragState = IDLE_DRAG;
    await openStartupPaths(drop.grants);
    if (drop.skipped > 0) status.message = `${drop.skipped} dropped ${drop.skipped === 1 ? 'item was' : 'items were'} not opened`;
  }

  async function openStartupPaths(grants: PathGrant[]) {
    for (const grant of grants) {
      try {
        if (grant.kind === 'document') await openDocumentPath(grant.token);
        else if (grant.kind === 'workspace') await openWorkspacePath(grant.token);
        else if (grant.kind === 'import') void importFile(grant.token, importHost);
      } catch (error) {
        status.message = String(error);
      }
    }
  }

  async function openFile(location?: string) {
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    // A refused pick (a non-Markdown file on a phone) rejects with the reason; say so instead of
    // leaving an unhandled rejection and a picker that closes with no explanation.
    let selected: Awaited<ReturnType<typeof pickMarkdownPath>>;
    try {
      selected = await pickMarkdownPath(location);
    } catch (error) {
      status.message = invokeErrorMessage(error);
      return;
    }
    if (selected) await openStartupPaths([selected]);
  }

  /** An open document nobody has written in yet is used before another one is made. */
  function writeOnBlank(): boolean {
    const blank = store.tabs.find((tab) => !tab.source.trim() && /^Untitled( \d+)?\./u.test(tab.meta.fileName ?? ''));
    if (!blank) return false;
    selectTab(blank.id);
    setDocumentView('write');
    shell.caretRequest = { from: 0, to: 0 };
    return true;
  }

  async function newDocument(source?: string) {
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    // On the phone a new document is a real file in My documents from the start, so it saves itself.
    if (phoneShell && !source && writeOnBlank()) return;
    if (phoneShell && workspace?.library && await fileActions.createNow(source ?? '', settings.newDocumentType)) return;
    await opener.open({
      loadingTitle: 'Creating document…',
      load: () => createUntitledDocument(markdownProfile, compatibilityTarget, source),
      errorPrefix: 'Could not create document',
      status: { during: 'Creating document…', after: STATUS_READY },
      enterEditing: true,
      track: false,
    });
  }

  /** The workspace's own tree decides where a new document goes; without one it stays untitled. */
  function newFromTemplate(folder = '') {
    fileActions.open({ kind: 'new', folder });
  }

  const revealLabel = isMac ? 'Show in Finder' : /Win/i.test(navigator.platform) ? 'Show in Explorer' : 'Show in folder';

  // ---- The library: every document of the open folder, in one place.
  let libraryOpen = $state(false);
  let LibraryScreen = $state.raw<typeof import('./components/LibraryScreen.svelte').default>();
  /** The library shows a folder whole, however deep the file tree was set to look. */
  let wholeWorkspace = $state(false);

  /** The open folder, or the app's own documents when there is none. */
  async function ensureWorkspace(): Promise<boolean> {
    if (workspace) return true;
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return false;
    }
    try {
      const info = await openLibrary(true);
      if (info && !workspace) {
        if (phoneShell) workspace = info;
        else adoptWorkspace(info);
      }
    } catch (error) {
      status.message = `Your documents could not be listed: ${invokeErrorMessage(error)}`;
    }
    return Boolean(workspace);
  }

  async function showLibrary() {
    if (!(await ensureWorkspace())) return;
    if (layout.sidebarsAreDrawers) closeDrawers();
    LibraryScreen ??= (await import('./components/LibraryScreen.svelte')).default;
    if (phoneShell) finishEditing();
    else if (active) void nameWhenSaved(active.id);
    libraryOpen = true;
    if (workspace && !workspace.library && (workspace.scanDepth ?? 0) < 12) {
      wholeWorkspace = true;
      void changeScanDepth(scanDepth);
    }
  }

  async function showBackup() {
    dialogs.settings = true;
    await tick();
    document.getElementById('places-heading')?.scrollIntoView({ block: 'start' });
    focusElementById('places-heading');
  }

  /** Straight to an empty page in Notes; it names itself after its first line. */
  async function quickNote() {
    libraryOpen = false;
    if (layout.sidebarsAreDrawers) closeDrawers();
    if (!(await ensureWorkspace()) || writeOnBlank()) return;
    if (active) await nameWhenSaved(active.id);
    await fileActions.createNow('', settings.newDocumentType, 'Notes');
  }

  /** "New note" on the phone's app icon: asked for at the start, or while the app is open. */
  async function takeAskedNote() {
    if (!(isTauri && screenRotation.available && await takeQuickNote().catch(() => false))) return;
    await quickNote();
    // Nobody has touched the page yet, so Android does not show the keyboard by itself.
    for (let turn = 0; turn < 20; turn += 1) {
      const field = document.activeElement;
      if (field instanceof HTMLElement && field.isContentEditable) { await showKeyboard().catch(() => undefined); return; }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const fileActions = new FileActions({
    workspace: () => workspace,
    settle: () => autosave.flushAll(store.tabs.map((tab) => tab.id)),
    openFiles: () => store.tabs.map((tab) => ({
      id: tab.id,
      path: tab.meta.path,
      title: tab.title,
      dirty: tab.dirty,
    })),
    notify: (message) => { status.message = message; },
    rescan: () => changeScanDepth(scanDepth),
    openRelative: async (relativePath) => {
      libraryOpen = false;
      const target = workspace;
      if (!target) return;
      await opener.open({
        loadingTitle: 'Opening document…',
        load: () => openWorkspaceDocument(target.id, relativePath, markdownProfile, compatibilityTarget),
        errorPrefix: 'Could not open document',
        isStale: () => workspace?.id !== target.id,
        enterEditing: true,
      });
    },
    openUntitled: (source) => newDocument(source),
    followMove: followMovedDocument,
    closeFile: completeCloseTab,
    relocateRecent: (from, to) => {
      recentDocuments = relocateRecentDocuments(recentDocuments, from, to);
      persistRecentDocumentPaths(recentDocuments);
    },
    movePin: async (from, relativePath) => {
      const target = workspace;
      if (!target || !library.isPinned(from)) return;
      await library.setPinned(from, false);
      await library.setWorkspacePinned(target, relativePath, true);
    },
    exportDocument: exportActiveDocument,
    shareDocument: shareActiveDocument,
  });

  /** A moved document gets a new id; whoever was busy with the old one looks here. */
  const movedIds = new Map<string, string>();

  /** Point an open tab at the new location of its file. Moving is refused while it has unsaved edits. */
  async function followMovedDocument(id: string, relativePath: string) {
    const target = workspace;
    const previous = store.get(id);
    if (!target || !previous) return;
    const document = await openWorkspaceDocument(target.id, relativePath, markdownProfile, compatibilityTarget);
    const wasActive = store.activeId === id;
    releaseTabRuntimeState(id);
    store.renameInHistory(id, document.id);
    store.replace(id, asOpenTab(document));
    if (wasActive) {
      shell.clear();
      store.activeId = document.id;
    }
    cacheRenderedSnapshot(document.id, document.source, document);
    removeRecentDocument(previous.meta.path);
    rememberOpenedDocument(document.meta.path);
    if (document.id !== id) {
      movedIds.set(id, document.id);
      void clearRecovery(id);
      void closeDocument(id);
    }
  }

  function openFromCloud(kind: 'file' | 'folder', location: string) {
    fileActions.close();
    void (kind === 'file' ? openFile(location) : openFolder(location));
  }

  async function openFolder(location?: string) {
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    const selected = await pickWorkspacePath(location);
    if (selected) await openWorkspacePath(selected.token);
  }

  async function openDocumentPath(token: string, existingLoadingGeneration?: number) {
    if (!isTauri) return;
    await opener.open({
      loadingTitle: 'Opening document…',
      loadingGeneration: existingLoadingGeneration,
      load: () => openDocumentGrant(token, markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not open document',
      status: { during: 'Opening document…', after: STATUS_READY },
      enterEditing: editsOnOpenFor(layout.kind, settings.openIn),
    });
  }

  function rememberOpenedDocument(path: string) {
    const next = rememberRecentDocument(recentDocuments, path);
    recentDocuments = next;
    persistRecentDocumentPaths(next);
  }

  async function openRecentDialog() {
    openRecentList();
    if (!isTauri || !recentDocuments.length) return;
    try {
      recentDocuments = normalizeRecentDocumentPaths(await validateRecentDocumentPaths(recentDocuments));
      persistRecentDocumentPaths(recentDocuments);
    } catch {
      // Recent history is optional; the existing list remains usable if the
      // native validation call is temporarily unavailable.
    }
  }

  function openRecentList() {
    dialogs.openRecent();
    void tick().then(() => focusElementById('recent-close'));
  }

  function openPalette() {
    paletteIndex = 0;
    dialogs.openPalette();
    void tick().then(() => focusElementById('palette-input'));
  }

  function closePalette() {
    paletteQuery = '';
    dialogs.closePalette();
  }

  function removeRecentDocument(path: string) {
    recentDocuments = removeRecentDocumentPath(recentDocuments, path);
    persistRecentDocumentPaths(recentDocuments);
  }

  function clearRecentDocuments() {
    if (!recentDocuments.length) return;
    recentDocuments = [];
    persistRecentDocumentPaths([]);
    status.message = 'Recent documents cleared';
  }

  async function togglePinCurrentDocument() {
    const path = active?.meta.path;
    if (!path) return;
    const pin = !library.isPinned(path);
    const done = await library.setPinned(path, pin);
    const name = path.split(/[\\/]/).pop() ?? path;
    status.message = done ? (pin ? `Pinned ${name}` : `Unpinned ${name}`) : `Could not ${pin ? 'pin' : 'unpin'} ${name}`;
  }

  async function openQuickOpenItem(item: QuickOpenItem) {
    quickOpenOpen = false;
    if (item.node && workspace) {
      await openTreeNode(item.node);
      return;
    }
    if (item.path) await openRecent(item.path);
  }

  async function openRecent(path: string) {
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    if (!recentDocuments.includes(path) && !library.isPinned(path)) return;
    openingRecentPath = path;
    const loadingGeneration = loading.begin('Opening recent document…');
    try {
      const grant = await issueRecentDocumentGrant(path);
      if (!grant) {
        removeRecentDocument(path);
        status.message = 'That file has moved or been deleted';
        return;
      }
      await openDocumentPath(grant.token, loadingGeneration);
      dialogs.closeRecent();
    } catch (error) {
      status.message = `Could not open recent document: ${invokeErrorMessage(error)}`;
    } finally {
      loading.finish(loadingGeneration);
      openingRecentPath = undefined;
    }
  }

  async function openWorkspacePath(token: string) {
    if (!isTauri) return;
    const operation = ++workspaceOperationGeneration;
    const requestedDepth = scanDepth;
    searchGeneration += 1;
    searchResults = [];
    status.message = 'Looking for documents…';
    workspaceLoading = true;
    treeScanning = true;
    try {
      const nextWorkspace = await openWorkspaceGrant(token, requestedDepth);
      if (operation !== workspaceOperationGeneration) return;
      adoptWorkspace(nextWorkspace);
    } catch (error) {
      if (operation === workspaceOperationGeneration) status.message = `Could not open the folder: ${invokeErrorMessage(error)}`;
    } finally {
      if (operation === workspaceOperationGeneration) {
        workspaceLoading = false;
        treeScanning = false;
      }
    }
  }

  /** Show a freshly opened workspace (the sidebars open only if nothing else was on screen). */
  function adoptWorkspace(nextWorkspace: WorkspaceInfo) {
    if (showWelcome && !active && !layout.sidebarsAreDrawers) {
      leftCollapsed = false;
      rightCollapsed = false;
    }
    workspace = nextWorkspace;
    wholeWorkspace = false;
    showWelcome = false;
    applyWorkspaceScanStatus(nextWorkspace);
  }

  /**
   * Phones, launch with nothing to open (the process was killed, or the app was swiped away): bring
   * back the document the reader was in, at the reading position the reader session remembered.
   * Rust decides (an "Open with"/"Share" launch, a deliberate close, cleared recents and a missing
   * file all yield no grant); anything the reader opened meanwhile wins.
   */
  async function resumeRememberedDocument(): Promise<boolean> {
    if (!isTauri || (workspace && !workspace.library) || active) return false;
    const grant = await resumeLastDocumentGrant();
    if (!grant || grant.kind !== 'document' || (workspace && !workspace.library) || active) return false;
    const loadingGeneration = loading.begin('Reopening your last document…');
    try {
      armSilentResume();
      await openDocumentPath(grant.token, loadingGeneration);
      return true;
    } catch {
      return false;
    } finally {
      loading.finish(loadingGeneration);
    }
  }

  // Remember which document the reader is in so a killed process comes back to it; closing the
  // last document on purpose forgets it. Rust only accepts documents it already lists as recent.
  let resumeTracked = false;
  $effect(() => {
    if (!isTauri || !layout.sidebarsAreDrawers) return;
    const path = active?.meta.path;
    if (path) {
      resumeTracked = true;
      void setResumeDocument(path).catch(() => undefined);
    } else if (resumeTracked && store.tabs.length === 0) {
      resumeTracked = false;
      void setResumeDocument(null).catch(() => undefined);
    }
  });

  /** Launch with nothing to open: bring back the folder the reader was last in, if it is still there. */
  async function reopenRememberedWorkspace() {
    if (!isTauri || workspace || active || !library.reopenWorkspace) return;
    const operation = ++workspaceOperationGeneration;
    try {
      workspaceLoading = true;
      treeScanning = true;
      status.message = 'Reopening your last folder…';
      const remembered = await reopenLastWorkspace(scanDepth);
      // Anything the reader or the system opened meanwhile wins.
      if (operation !== workspaceOperationGeneration || workspace || active) return;
      if (remembered) adoptWorkspace(remembered);
      else status.message = STATUS_READY;
    } catch {
      if (operation === workspaceOperationGeneration) status.message = STATUS_READY;
    } finally {
      if (operation === workspaceOperationGeneration) {
        workspaceLoading = false;
        treeScanning = false;
      }
    }
  }

  function applyWorkspaceScanStatus(nextWorkspace: WorkspaceInfo) {
    const count = nextWorkspace.indexedFiles;
    const skipped = nextWorkspace.warnings.length;
    status.message = `${count ? `${count} document${count === 1 ? '' : 's'}` : 'No documents'} in ${nextWorkspace.name}${skipped ? `; ${skipped} folder${skipped === 1 ? '' : 's'} could not be read` : ''}`;
  }

  async function changeScanDepth(next: number) {
    const requestedWorkspace = workspace;
    // The phone's own documents are always shown whole.
    const quiet = Boolean(requestedWorkspace?.library);
    const requestedDepth = quiet || wholeWorkspace ? 12 : settings.setScanDepth(next);
    if (!requestedWorkspace || !isTauri) return;
    const operation = ++workspaceOperationGeneration;
    searchGeneration += 1;
    searchResults = [];
    treeScanning = true;
    if (!quiet) status.message = 'Looking for documents…';
    try {
      const nextWorkspace = await refreshWorkspace(requestedWorkspace.id, requestedDepth);
      if (operation !== workspaceOperationGeneration || workspace?.id !== requestedWorkspace.id) return;
      workspace = nextWorkspace;
      // A rescan is also the documented way to retry failed backlinks.
      backlinksVersion += 1;
      if (!quiet) applyWorkspaceScanStatus(nextWorkspace);
    } catch (error) {
      if (operation === workspaceOperationGeneration) status.message = `Could not refresh the files: ${invokeErrorMessage(error)}`;
    } finally {
      if (operation === workspaceOperationGeneration) treeScanning = false;
    }
  }

  /** Phones: the app's own documents are its workspace, loaded behind whatever is on screen. */
  async function loadLibrary() {
    if (!isTauri || !layout.sidebarsAreDrawers || workspace) return;
    try {
      const info = await openLibrary(false);
      if (info && !workspace) workspace = info;
    } catch (error) {
      status.message = `Your documents could not be listed: ${invokeErrorMessage(error)}`;
    }
  }

  /** Phones: a copy of the open document, images included, among the app's own documents. */
  async function keepInLibrary() {
    const id = active?.id;
    if (!id || !workspace?.library) return;
    try {
      const target = await libraryTarget(`${exportName(id)}.slate`);
      const tab = store.get(id);
      if (!tab) return;
      const report = await exportTextpack(id, target.token, tab.source, true, markdownProfile);
      await changeScanDepth(scanDepth);
      const opened = workspace;
      if (!opened) return;
      await opener.open({
        loadingTitle: 'Opening document…',
        load: () => openWorkspaceDocument(opened.id, target.relativePath, markdownProfile, compatibilityTarget),
        errorPrefix: 'Could not open the copy',
        enterEditing: false,
      });
      const left = report.skipped.length;
      status.message = `Kept as ${target.relativePath}${left ? `; ${left} image${left === 1 ? '' : 's'} not included` : ''}`;
    } catch (error) {
      status.message = `Could not keep a copy: ${invokeErrorMessage(error)}`;
    }
  }

  async function printDocument() {
    const id = active?.id;
    if (!id) return;
    const tab = store.get(id);
    if (!tab) return;
    status.message = 'Preparing to print…';
    try {
      const { html } = await standaloneHtml(tab, remoteImagesEnabled, true);
      const { showPrintPage } = await import('./lib/print-page');
      showPrintPage(html, isAndroidWebview());
      status.message = STATUS_READY;
      if (isAndroidWebview()) await printPage(exportName(id));
      else window.print();
    } catch (error) {
      status.message = `Could not print: ${invokeErrorMessage(error)}`;
    }
  }

  /** Drawers overlay the document, so only one may be open at a time. */
  function setLeftCollapsed(next: boolean) {
    leftCollapsed = next;
    if (!next && layout.sidebarsAreDrawers) rightCollapsed = true;
  }

  function setRightCollapsed(next: boolean) {
    rightCollapsed = next;
    if (!next && layout.sidebarsAreDrawers) leftCollapsed = true;
  }

  function closeDrawers() {
    leftCollapsed = true;
    rightCollapsed = true;
  }

  // ---------------------------------------------------------------------------
  // Phone shell: sheets, subtitle, system Back.
  // ---------------------------------------------------------------------------
  const phoneShell = $derived(layout.sidebarsAreDrawers);
  // The native window title names the active document (and marks unsaved edits) on desktop windows.
  $effect(() => {
    if (!phoneShell) void setWindowTitle(windowTitleFor(active?.title, active ? needsSaving(active) : false));
  });
  /** Tabs as the bars show them: a dot only for work that will not save itself. */
  const shownTabs = $derived(store.tabs.map((tab) => ({ id: tab.id, title: tab.title, path: tab.meta.path, dirty: needsSaving(tab) })));
  /** The open document is one of the phone's own, not a file from somewhere else. */
  const inLibrary = $derived(Boolean(workspace?.library) && libraryPathKey(active?.meta.path ?? '').startsWith(`${libraryPathKey(workspace?.displayPath ?? '')}/`));
  const activeSubtitle = $derived.by(() => {
    if (!active) return workspace?.name ?? '';
    const place = workspace && (!workspace.library || inLibrary) ? workspace.name : recentDocumentSummary(active.meta.path).detail;
    // One quiet line: reading progress first ("42% · 3 min left"), then where the file lives.
    return [reader.summary, place].filter(Boolean).join(' · ');
  });
  // Leaving the phone shell (a resize to desktop width) ends a phone full screen, whose chrome is phone-only.
  // The Android system bars follow: hidden only while a phone full screen is on (always shown otherwise,
  // so a reloaded page or a recreated process never starts immersive).
  const phoneFullscreen = $derived(phoneShell && readerFullscreen);
  $effect(() => {
    if (!isAndroidWebview()) return;
    const on = phoneFullscreen;
    void setImmersive(on).catch(() => undefined);
    if (!on) return;
    // A rotation can bring the bars back; ask again once the new size has settled.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void setImmersive(true).catch(() => undefined), 250);
    };
    window.addEventListener('resize', again);
    return () => {
      window.removeEventListener('resize', again);
      if (timer !== undefined) clearTimeout(timer);
    };
  });
  // A rotation or resize back to the desktop shell must not leave a phone sheet mounted.
  $effect(() => {
    if (!phoneShell) {
      appMenuOpen = false;
      outlineSheetOpen = false;
      documentSwitcherOpen = false;
    }
  });
  const anyOverlayOpen = $derived(phoneShell && (!leftCollapsed || !rightCollapsed || dialogs.stack.depth > 0 || dialogs.palette || contextMenu !== null));
  // System Back peels one layer per press on a phone: the topmost overlay, then edit mode
  // (back to the reader), then the app itself.
  const backLayerOpen = $derived(anyOverlayOpen || (phoneShell && Boolean(active) && (editing || readerFullscreen)));
  const backGuard = typeof window === 'undefined' ? undefined : new BackGuard(
    windowBackGuardHost(),
    () => {
      // The command palette is not a stack dialog: it sits above everything, so Back closes it first.
      if (dialogs.palette) { closePalette(); return; }
      if (contextMenu) { contextMenu = null; return; }
      if (fileActions.menu) { fileActions.menu = null; return; }
      if (dialogs.stack.closeTop()) return;
      if (layout.sidebarsAreDrawers && (!leftCollapsed || !rightCollapsed)) closeDrawers();
      else if (readerFullscreen) exitReaderFullscreen();
      else finishEditing();
    },
    () => untrack(() => backLayerOpen),
  );
  $effect(() => { backGuard?.sync(backLayerOpen); });
  $effect(() => () => backGuard?.dispose());
  // Android leaves out history entries a page made before it was first touched, so right after "New
  // note" on the app icon Back would leave the app. While a layer is open, ask to be told instead.
  $effect(() => {
    if (!isTauri || !screenRotation.available || !backLayerOpen) return;
    const listening = onBackButtonPress(() => backGuard?.press());
    listening.catch(() => undefined);
    return () => { void listening.then((listener) => listener.unregister()).catch(() => undefined); };
  });
  function openAppMenu() {
    documentSwitcherOpen = false;
    appMenuOpen = true;
  }
  /** Earlier versions are kept for documents on disk only. */
  const hasVersions = $derived(isTauri && Boolean(active) && !isUntitledDocumentId(active?.id ?? ''));
  const appMenuActions: AppMenuActions = {
    save: () => void saveActive(),
    find: () => openFind(),
    copySource: () => void copyRendered(),
    exportDocument: () => openExport(),
    exportCopy: () => void saveActiveAs(),
    share: () => fileActions.open({ kind: 'share' }),
    print: () => void printDocument(),
    keepCopy: () => void keepInLibrary(),
    toggleReader: toggleReaderFullscreen,
    revealCompatibility: () => revealIssues('compatibility'),
    refreshPreview: () => void retryPreview(),
    setView: (next) => { setDocumentView(next); },
    toggleSplitLink: () => splitLink.toggle(),
    installUpdate: () => updater.promptInstall(),
    back: goBack,
    forward: goForward,
    showDocuments: () => { documentSwitcherOpen = true; },
    showFiles: () => { if (workspace?.library) void showLibrary(); else revealFiles(); },
    openGoogleLink: () => void openGoogleLink(importHost),
    showOutline: () => { outlineSheetOpen = true; },
    showInspect: () => revealInspect('links'),
    showVersions: () => showVersions(),
    openFile: () => void openFile(),
    newDocument: () => void newDocument(),
    newFromTemplate: () => newFromTemplate(),
    showRecent: () => void openRecentDialog(),
    openSettings: () => { dialogs.settings = true; },
  };
  const appMenuState = $derived<AppMenuState>({
    hasDocument: Boolean(active),
    dirty: Boolean(active && needsSaving(active)),
    hasVersions,
    canKeep: Boolean(workspace?.library && active) && !inLibrary,
    editing,
    readerFocus: readerFullscreen,
    view: view.choice,
    splitAllowed: layout.splitAllowed,
    splitLink: splitLink.enabled,
    updateLabel: updater.checkState === 'available' && updater.pending ? `Update ${formatVersionLabel(updater.pending.version)}` : '',
    canGoBack: store.canGoBack,
    canGoForward: store.canGoForward,
    documentCount: store.tabs.length,
    headingCount: active?.headings.length ?? 0,
    compatibilityLabel: compatibilitySummary.label,
    words: metrics.value?.words ?? 0,
    characters: metrics.value?.characters ?? 0,
    version: formatVersionLabel(appVersion),
  });

  function revealFiles() {
    setLeftCollapsed(false);
    leftPanel = 'files';
  }

  function revealInspect(panel: RightPanel) {
    setRightCollapsed(false);
    rightPanel = panel;
  }

  function revealIssues(filter: 'all' | 'compatibility' = 'all') {
    issueFilter = filter;
    revealInspect('issues');
  }

  function changeCompatibilityTarget(nextTarget: CompatibilityTarget) {
    if (nextTarget === compatibilityTarget) return;
    settings.setCompatibilityTarget(nextTarget);
    if (nextTarget === 'none') issueFilter = 'all';
    // The target changes diagnostics only. Refresh each open tab once so the
    // status chip and filtered Issues view never describe an older target.
    for (const tab of store.tabs) {
      void rerenderActiveDocument(tab.id, tab.source, markdownProfile);
    }
  }

  async function handleExternalChange(documentId: string) {
    const observed = store.tabs.find((item) => item.id === documentId);
    if (!observed || !isTauri) return;
    const generation = (externalChangeGenerations.get(documentId) ?? 0) + 1;
    externalChangeGenerations.set(documentId, generation);
    try {
      // Our own atomic save also trips the file watcher. Let an in-flight
      // save publish its new revision first, or the write would be mistaken
      // for an outside change and raise a false "file changed" conflict.
      await Promise.allSettled([pendingSaves.get(documentId), pendingSaveAs.get(documentId)]);
      if (externalChangeGenerations.get(documentId) !== generation) return;
      const inspection = await inspectDocument(documentId);
      // Re-read tab state after the native inspection. The user may have
      // typed, saved, or switched tabs while the filesystem check was in
      // flight; the original object is no longer authoritative.
      if (externalChangeGenerations.get(documentId) !== generation) return;
      const tab = store.tabs.find((item) => item.id === documentId);
      if (!tab || inspection.currentRevision === tab.revision) return;
      if (tab.dirty) {
        dialogs.conflict = {
          tabId: tab.id,
          diskSource: inspection.diskSource,
          currentRevision: inspection.currentRevision,
          diskMeta: inspection.diskMeta,
        };
        status.message = 'This file was changed by another app. Your edits are safe.';
      } else {
        // reloadTab resolves the same tab by ID and therefore cannot reload
        // another document if the active tab changed during the inspection.
        await reloadTab(tab.id, generation);
      }
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  /** A document chosen in the library: opened to read, with the file tree's behaviour. */
  function openLibraryDocument(relativePath: string) {
    const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    return openTreeNode({ id: relativePath, name, relativePath, isDirectory: false, children: [] });
  }

  async function openTreeNode(node: FileNode) {
    const requestedWorkspace = workspace;
    if (!requestedWorkspace || node.isDirectory) return;
    await opener.open({
      loadingTitle: 'Opening workspace document…',
      load: () => openWorkspaceDocument(requestedWorkspace.id, node.relativePath, markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not open document',
      isStale: () => workspace?.id !== requestedWorkspace.id,
    });
  }

  function clearSourceRenderTimer(tabId: string) {
    renderController.clearTimer(tabId);
  }

  function clearFilesystemLintTimer(tabId: string) {
    const timer = filesystemLintTimers.get(tabId);
    if (timer !== undefined) window.clearTimeout(timer);
    filesystemLintTimers.delete(tabId);
  }

  function clearLocalDiagnosticsTimer(tabId: string) {
    const timer = localDiagnosticTimers.get(tabId);
    if (timer !== undefined) window.clearTimeout(timer);
    localDiagnosticTimers.delete(tabId);
  }

  function scheduleLocalDiagnosticsRefresh(tabId: string, source: string, contentRevision: number, profile: MarkdownProfile, renderedMapKey: string) {
    const key = `${profile}:${contentRevision}:${renderedMapKey}`;
    if (localDiagnosticKeys.get(tabId) === key) return;
    clearLocalDiagnosticsTimer(tabId);
    localDiagnosticTimers.set(tabId, window.setTimeout(() => {
      localDiagnosticTimers.delete(tabId);
      const current = store.tabs.find((entry) => entry.id === tabId);
      if (!current || current.source !== source || markdownProfile !== profile) return;
      // Local diagnostics are advisory. Never compete with a source render or
      // parse a large document while the split panes are still converging on
      // the same revision; the next rendered-map effect will schedule it.
      if (current.renderedSource !== source || current.sourceMap.version !== 1) return;
      const sourceMap = renderedMapKey && current.renderedSource === source
        ? current.sourceMap
        : undefined;
      // Time-sliced: a very large document is scanned over many short tasks and
      // abandoned as soon as the source, profile or tab changes underneath it.
      const stillCurrent = () => {
        const latest = store.tabs.find((entry) => entry.id === tabId);
        return Boolean(latest && latest.source === source && latest.renderedSource === source && markdownProfile === profile);
      };
      void analyzeMarkdownAsync(source, profile, sourceMap, createPace(), stillCurrent).then((diagnostics) => {
        if (!diagnostics || !stillCurrent()) return;
        localDiagnosticsByTab.set(tabId, diagnostics);
        localDiagnosticKeys.set(tabId, key);
        localDiagnosticsVersion += 1;
      });
    }, LOCAL_DIAGNOSTIC_IDLE_MS));
  }

  /** Release all per-tab async/cache state without changing visible tabs. */
  function releaseTabRuntimeState(tabId: string) {
    clearFilesystemLintTimer(tabId);
    clearLocalDiagnosticsTimer(tabId);
    localDiagnosticKeys.delete(tabId);
    localDiagnosticsByTab.delete(tabId);
    localDiagnosticsVersion += 1;
    recoveryController.cancelTimer(tabId);
    renderController.releaseTab(tabId);
    sourceHistory.delete(tabId);
    sourceRedoHistory.delete(tabId);
    externalChangeGenerations.delete(tabId);
    renderedSnapshots.delete(tabId);
    if (store.activeId === tabId) {
    }
  }

  function scheduleRecoverySnapshot(tabId: string, source: string) {
    const current = store.tabs.find((tab) => tab.id === tabId);
    if (!current || current.source !== source) return;
    recoveryController.schedule(tabId);
  }

  function renderUpdatedSource(
    tabId: string,
    source: string,
    renderGeneration: number,
    options?: { skipFilesystemLint?: boolean },
  ) {
    renderController.enqueue(tabId, source, renderGeneration, options);
  }

  function scheduleFilesystemLintRefresh(tabId: string) {
    if (!isTauri) return;
    const existing = filesystemLintTimers.get(tabId);
    if (existing !== undefined) window.clearTimeout(existing);
    filesystemLintTimers.set(tabId, window.setTimeout(() => {
      filesystemLintTimers.delete(tabId);
      void refreshFilesystemIssues(tabId);
    }, FILESYSTEM_LINT_IDLE_MS));
  }

  async function refreshFilesystemIssues(tabId: string) {
    const tab = store.tabs.find((entry) => entry.id === tabId);
    if (!tab || tab.renderedSource !== tab.source || tab.sourceMap.version !== 1) return;
    const profile = markdownProfile;
    const target = compatibilityTarget;
    const sourceHash = tab.sourceMap.sourceHash;
    const finishLint = performanceSpan('filesystem-lint.refresh', { sourceBytes: tab.source.length });
    try {
      const issues = await lintDocumentReferences(tabId, tab.sourceMap, profile, target);
      const current = store.tabs.find((entry) => entry.id === tabId);
      if (!current || current.source !== tab.source || current.sourceMap.sourceHash !== sourceHash
        || markdownProfile !== profile || compatibilityTarget !== target) return;
      store.tabs = store.tabs.map((entry) => entry.id === tabId
        ? { ...entry, issues: mergeFilesystemIssues(entry.issues, issues) }
        : entry);
    } catch {
      // Filesystem lint refresh is best-effort and must not block editing.
    } finally {
      finishLint();
    }
  }

  function updateSource(
    source: string,
    preserveHistory = false,
    targetTabId?: string,
    options?: {
      render?: 'immediate' | 'debounced' | 'none';
      preserveRenderedMap?: boolean;
      skipFilesystemLint?: boolean;
    },
  ) {
    const tabId = targetTabId ?? active?.id;
    if (!tabId || !store.tabs.some((tab) => tab.id === tabId)) return;
    performanceCount('source-change.requested');
    if (!preserveHistory) {
      sourceHistory.delete(tabId);
      sourceRedoHistory.delete(tabId);
    }
    const renderGeneration = nextRenderGeneration(tabId);
    // Every DOM map ID and source selection belongs to the previous revision.
    // Clear them before the asynchronous render so a coincidental map ID or
    // stale range cannot be projected onto the new source.
    if (store.activeId === tabId && !options?.preserveRenderedMap) {
      shell.hoveredMapId = undefined;
      shell.selectedMapId = undefined;
      shell.selectedVisual = undefined;
    }
    store.tabs = store.tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      return {
        ...applyTabSourceUpdate(tab, source, options),
        dirty: tabDirtyAfterSourceChange(tab, source),
      };
    });
    clearSourceRenderTimer(tabId);
    scheduleRecoverySnapshot(tabId, source);
    autosave.schedule(tabId);
    if (options?.render === 'none') {
      performanceCount('source-change.render-suppressed');
      // Visual drafts deliberately wait to rerender until the block loses
      // focus, but crash recovery must not wait for that blur event.
      scheduleRecoverySnapshot(tabId, source);
      return;
    }
    if (options?.render === 'debounced') {
      performanceCount('source-change.render-debounced');
      const runDebouncedRender = () => {
        renderUpdatedSource(tabId, source, renderGeneration, { skipFilesystemLint: true });
      };
      if (source.length <= FAST_RENDER_SOURCE_BYTES) {
        runDebouncedRender();
        return;
      }
      renderController.scheduleDebounced(tabId, SOURCE_RENDER_DEBOUNCE_MS, runDebouncedRender);
      return;
    }
    renderUpdatedSource(tabId, source, renderGeneration, {
      skipFilesystemLint: options?.skipFilesystemLint === true,
    });
  }

  async function rerenderActiveDocument(tabId: string, source: string, profile: MarkdownProfile) {
    await renderController.rerender(tabId, source, profile);
  }

  function updateSelection(from: number, to: number) {
    performanceCount('source-selection.updated');
    shell.editor = { from, to };
    const mirroredVisualSelection = shell.selectedVisual
      && shell.selectedVisual.from === from
      && shell.selectedVisual.to === to;
    if (!mirroredVisualSelection) {
      shell.selectedVisual = undefined;
      shell.sourceActive = true;
    }
    if (!active) return;
    const mapped = mappingSourceFor(active);
    if (!mapped || mapped.source !== active.source) {
      if (!mirroredVisualSelection) {
        shell.selectedMapId = undefined;
      }
      return;
    }
    const resolution = sourceSelectionMapResolution(mapped, from, to, activeSourceSelectionIndex);
    shell.selectedMapId = resolution?.mapId;
    if (resolution?.fallback && from !== to) status.message = '';
  }

  function updateSourceHover(from: number | null, to: number | null) {
    if (!active || from === null || to === null) {
      if (shell.hoveredMapId !== undefined) shell.hoveredMapId = undefined;
      return;
    }
    const mapped = mappingSourceFor(active);
    if (!mapped || mapped.source !== active.source) {
      if (shell.hoveredMapId !== undefined) shell.hoveredMapId = undefined;
      return;
    }
    const nextMapId = sourceSelectionMapResolution(mapped, from, to, activeSourceSelectionIndex)?.mapId;
    // CodeMirror pointermove is sampled once per animation frame, but the
    // pointer can still move many times inside one mapped block. Avoid
    // needlessly invalidating the entire ribbon/preview state in that case.
    if ((nextMapId ?? undefined) !== shell.hoveredMapId) shell.hoveredMapId = nextMapId;
  }

  let hoverFrame: number | undefined;
  let pendingHoverMapId: string | undefined;
  function updateVisualHover(mapId: string | null) {
    pendingHoverMapId = mapId ?? undefined;
    if (hoverFrame !== undefined) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = undefined;
      shell.hoveredMapId = pendingHoverMapId;
    });
  }

  function updateVisualSelection(mapId: string | null, sourceSelection?: TextSelection) {
    shell.selectedMapId = mapId ?? undefined;
    const resolvedSelection = active
      ? renderedSelectionForSource(active, activeSourceSelectionIndex, mapId, sourceSelection)
      : sourceSelection;
    shell.selectedVisual = resolvedSelection;
    shell.caretMoves += 1;
    shell.sourceActive = false;
    if (resolvedSelection) {
      shell.editor = resolvedSelection;
    }
  }


  /**
   * Where an insert goes when the rendered page has a caret but no selected text. The caret
   * selects its whole block for the formatting tools, which an insert must not replace.
   */
  function visualInsertPlace(): InsertPlace | null {
    void shell.caretMoves;
    if (!active || !writing) return null;
    const { from, to } = shell.editor;
    if (from !== to) return null;
    const { source, sourceMap, renderedSource } = active;
    return {
      source,
      caret: from,
      exact: true,
      get blockEnd() {
        const at = carryOffset(source, renderedSource, from);
        return Math.max(from, carryOffset(renderedSource, source, outermostBlockEnd(renderedSource, sourceMap, { from: at, to: at })));
      },
    };
  }

  /** Let the user choose a picture and copy it into the document's assets. */
  async function pickDocumentImage(): Promise<PickedImage | null> {
    const tab = active;
    if (!tab) return null;
    if (isUntitledDocumentId(tab.id)) throw new Error('Save the document first, so the picture has a place to go.');
    const folder = assetFolder;
    const grant = await pickImagePath();
    if (!grant) return null;
    const staged = await copySelectedImage(tab.id, grant.token, folder);
    const used = () => store.get(tab.id)?.source.includes(staged.relativePath.split('/').at(-1) ?? staged.relativePath);
    return {
      path: staged.relativePath,
      name: recentDocumentName(staged.relativePath).replace(/\.[^.]+$/, '').replaceAll(/[-_]+/g, ' ').trim(),
      settle: async () => {
        await tick();
        if (!used()) { await discardStagedAsset(tab.id, staged.cleanupToken); return; }
        await commitStagedAsset(tab.id, staged.cleanupToken);
        // An opened .md goes back to its own place without its pictures.
        status.message = isPrivateImportPath(tab.meta.path) && !/\.(?:slate|textpack)$/i.test(tab.meta.path)
          ? 'Picture added on this device. Share or export as Slate to send it with the text.'
          : 'Picture added';
      },
    };
  }

  function requestInsertDialog(kind: InsertKind) {
    insertDialogToken += 1;
    insertDialogRequest = { kind, token: insertDialogToken };
  }

  function handleSourceSlashCommand(command: SlashCommand, selection: TextSelection) {
    if (!active || selection.from < 0 || selection.to < selection.from || selection.to > active.source.length) return;
    if (!slashCommandAvailable(command, markdownProfile)) {
      status.message = `/${command.replaceAll('-', ' ')} does not work in the ${markdownProfile} format`;
      return;
    }
    const typedCommand = active.source.slice(selection.from, selection.to);
    if (!/^\/[a-z-]*$/i.test(typedCommand)) return;

    const dialogKind = slashCommandInsertKind(command);
    if (dialogKind) {
      const cleared = replaceExpectedText(active.source, selection, typedCommand, '');
      if (!cleared) {
        status.message = 'The document changed. Try again.';
        return;
      }
      recordSourceChange(active.id, active.source, cleared.source, selection, cleared.selection);
      shell.editor = cleared.selection;
      shell.selectedVisual = undefined;
      shell.caretRequest = { ...cleared.selection };
      void updateSource(cleared.source, true);
      requestInsertDialog(dialogKind);
      status.message = '';
      return;
    }

    const result = insertSlashCommand(active.source, selection, command);
    if (!result) return;
    recordSourceChange(active.id, active.source, result.source, selection, result.selection);
    shell.editor = result.selection;
    shell.selectedVisual = undefined;
    shell.caretRequest = { ...result.selection };
    void updateSource(result.source, true);
    status.message = `Inserted ${command.replaceAll('-', ' ')}`;
  }

  // Typing on the writing page does not move the selection "again" once the text has been mapped, so
  // the tools for the block around the caret are refreshed when the map catches up.
  $effect(() => {
    if (!writing || !active || active.renderedSource !== active.source || active.sourceMap.version !== 1) return;
    void active.sourceMap;
    untrack(() => updateSelection(shell.editor.from, shell.editor.to));
  });

  function revealMapInSource(mapId: string) {
    if (!active) return;
    const selection = mappedSelectionFor(active, mapId);
    if (!selection) {
      status.message = 'One moment, the page is still updating';
      return;
    }
    if (!setViewMode('split')) return;
    shell.selectedMapId = mapId;
    shell.editor = selection;
    shell.selectedVisual = selection;
    status.message = '';
  }

  function revealIssue(issue: Issue) {
    if (active && issue.sourceByteStart !== undefined && issue.sourceByteEnd !== undefined) {
      const from = utf8ByteOffsetToUtf16(active.source, issue.sourceByteStart);
      const to = utf8ByteOffsetToUtf16(active.source, issue.sourceByteEnd);
      if (from !== null && to !== null && from <= to && setViewMode('split')) {
        shell.selectedMapId = issue.mapId;
        shell.editor = { from, to };
        shell.selectedVisual = { from, to };
        shell.sourceActive = true;
        status.message = '';
        return;
      }
    }
    if (!issue.mapId) {
      status.message = issue.detail;
      return;
    }
    revealMapInSource(issue.mapId);
  }

  function fixIssue(issue: Issue) {
    if (!active || !issue.fix) return;
    if (!editing) {
      status.message = 'Switch to Write to apply this fix';
      return;
    }
    const result = applyIssueFix(active.source, issue, active.sourceMap.sourceHash);
    if (!result) {
      status.message = 'One moment, the page is still updating';
      return;
    }
    const beforeSelection = { from: issue.fix.from, to: issue.fix.to };
    recordSourceChange(active.id, active.source, result.source, beforeSelection, result.selection, 'diagnostic-fix');
    shell.editor = result.selection;
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    updateSource(result.source, true);
    status.message = `Applied fix: ${issue.fix.label}`;
  }

  function toggleEditing() {
    if (phoneShell && readerFullscreen) return;
    if (editing) {
      finishEditing();
      return;
    }
    // The pencil on a phone's Raw view edits the plain Markdown there; everywhere else it writes on the page.
    if (phoneShell && mode === 'source') settings.setEditingPreference(true);
    else setDocumentView('write');
  }

  /** The place at the top of whatever shows the document now, to keep it across a switch. */
  function readingPlace(): number | null {
    return renderedViewVisible ? renderedTopSourceOffset(sourceSpanLookup) : rawTopSourceOffset();
  }

  /** Read, write, raw or split: the one switch for how the document is shown. */
  function setDocumentView(next: DocumentView): boolean {
    if (next === view.choice) return true;
    if (next === 'source' || next === 'split') return setViewMode(next);
    const place = active ? readingPlace() : null;
    settings.setEditingPreference(next === 'write');
    view.setMode('rendered');
    shell.clearMapped();
    if (place !== null) {
      if (next === 'write') revealRawSourceOffset(place);
      else revealRenderedSourceOffset(sourceSpanLookup, place);
    }
    // Typing works at once. A phone would cover half the page with its keyboard, so there a tap places the caret.
    if (next === 'write' && active && (!phoneShell || !active.source.trim())) {
      const at = lineEndAt(active.source, place ?? 0);
      shell.caretRequest = { from: at, to: at };
    }
    return true;
  }

  // Turning a phone takes the place of the document along: Split becomes one surface and back.
  let wasCompact = layout.compact;
  $effect.pre(() => {
    const compact = layout.compact;
    untrack(() => {
      if (compact === wasCompact) return;
      wasCompact = compact;
      if (!active || view.mode !== 'split') return;
      // The surfaces on the page are still the ones from before the turn.
      const place = renderedTopSourceOffset(sourceSpanLookup) ?? rawTopSourceOffset();
      if (place === null) return;
      void tick().then(() => {
        if (view.renderedViewVisible) revealRenderedSourceOffset(sourceSpanLookup, place);
        if (view.writing || view.sourceViewVisible) revealRawSourceOffset(place);
      });
    });
  });

  function showVersions() {
    if (hasVersions && active) dialogs.versionsTabId = active.id;
  }

  async function restoreVersion(tabId: string, source: string) {
    const tab = store.get(tabId);
    if (!tab || tab.source === source) return;
    await keepVersion(tabId, tab.source);
    // One ordinary edit: Undo brings the current text back too.
    if (store.activeId === tabId) await applySourceEdit(() => ({ source, selection: { from: 0, to: 0 } }));
    status.message = 'Restored the earlier version';
  }

  function finishEditing() {
    if (!editing) return;
    setDocumentView('read');
    status.message = '';
    if (active) void nameWhenSaved(active.id);
  }

  /** Writing is done: save, and let a new document on the phone take its title as its name. Returns the id it has now. */
  async function nameWhenSaved(id: string): Promise<string> {
    await autosave.flush(id);
    const tab = store.get(id);
    if (tab && !tab.dirty) await fileActions.nameAfterText(id, tab.source);
    const now = movedIds.get(id) ?? id;
    movedIds.delete(id);
    return now;
  }

  function setViewMode(next: ViewMode): boolean {
    // A view switch can remove the rendered pane and therefore destroy a
    // contentEditable block. Commit its source-range patch before changing
    // the view, while allowing no-op clicks to leave the active caret alone.
    if (!layout.splitAllowed && next === 'split') next = 'source';
    // Keep the reader's place (as a source offset) instead of restarting at the top of the other view.
    const place = active && next !== mode ? readingPlace() : null;
    view.setMode(next);
    if (place !== null) {
      // Both panes in Split: one that has just been made would pull the other to the top with it.
      if (next !== 'rendered' || view.writing) revealRawSourceOffset(place);
      if (next === 'split' || (next !== 'source' && !view.writing)) revealRenderedSourceOffset(sourceSpanLookup, place);
    }
    return true;
  }

  const sourceSpanLookup: SourceSpanLookup = (mapId) => activeSourceSelectionIndex?.byMapId.get(mapId);

  // Split view's linked scrolling: both panes follow the same document position through the source map.
  const splitScrollLink = createSplitScrollLink({
    renderedScroller: renderedPaneElement,
    lookup: sourceSpanLookup,
    enabled: () => splitLink.enabled,
  });
  const splitLinkTabId = $derived(active?.id);
  $effect(() => {
    const linked = splitViewVisible && splitLink.enabled && Boolean(splitLinkTabId) && sourceEditorMounted;
    if (!linked) return;
    splitScrollLink.start();
    splitScrollLink.alignWhenReady('rendered');
    return () => splitScrollLink.stop();
  });

  /** The phone app bar's Menu button: focus target when a header chip does not exist there. */
  const PHONE_MENU_TRIGGER = '.app-toolbar .toolbar-menu';

  function enterReaderFullscreen() {
    if (!active || readerFullscreen) return;
    // A phone's full screen is for reading only: finish editing first (exiting returns to Read).
    if (phoneShell && editing) finishEditing();
    readerFullscreenReturnState = view.snapshot();
    readerFullscreenReturnFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    if (!setViewMode('rendered')) {
      readerFullscreenReturnState = null;
      readerFullscreenReturnFocus = null;
      return;
    }
    readerFullscreen = true;
    // The phone overlay auto-hides (inert) and a programmatic focus on its button makes WebView drop a
    // caret at the end of the document, which the selection bridge mirrors and scrolls to. Desktop only.
    if (!phoneShell) void tick().then(() => focusElementById('reader-fullscreen-exit'));
  }

  function exitReaderFullscreen() {
    if (!readerFullscreen) return;
    readerFullscreen = false;
    const restore = readerFullscreenReturnState;
    readerFullscreenReturnState = null;
    if (restore) view.apply(restore);
    const returnFocus = readerFullscreenReturnFocus;
    readerFullscreenReturnFocus = null;
    void tick().then(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
      else focusElementById('reader-focus-toggle', PHONE_MENU_TRIGGER);
    });
  }

  function toggleReaderFullscreen() {
    if (readerFullscreen) exitReaderFullscreen();
    else enterReaderFullscreen();
  }

  // The preview is a native modal <dialog>: it restores focus to the control
  // that opened it when it unmounts, so no return-focus bookkeeping is needed.
  function openMediaPreview(preview: MediaPreviewData) {
    mediaPreview = preview;
  }

  function closeMediaPreview() {
    mediaPreview = null;
  }

  /** Ctrl+B and the like in the editor: the selection, the word at the caret, or what is typed next. */
  function formatEditorSelection(action: FormatAction): void {
    if (!active) return;
    if (action === 'underline' && markdownProfile === 'commonmarkStrict') {
      status.message = 'Underline does not exist in CommonMark Strict';
      return;
    }
    const { from, to } = shell.editor;
    const marker = action === 'bold' ? '**' : action === 'italic' ? '*' : '';
    const nothingHere = from === to && marker && applyFormattingAt(active.source, from, action).source === active.source;
    const atClosingMarker = from === to && marker && active.source.startsWith(marker, from) && /\S/.test(active.source[from - 1] ?? '');
    if (nothingHere || atClosingMarker) {
      // Nothing to format yet: type between the markers, and press again to step out of them.
      if (active.source.startsWith(marker, from)) { shell.editor = { from: from + marker.length, to: from + marker.length }; shell.caretRequest = { ...shell.editor }; return; }
      void applySourceEdit((current) => ({ source: `${current.slice(0, from)}${marker}${marker}${current.slice(from)}`, selection: { from: from + marker.length, to: from + marker.length } }), false, true);
      return;
    }
    void applySourceEdit((current) => (from === to ? applyFormattingAt(current, from, action) : applyFormatting(current, { from, to }, action)), false, true);
  }

  function moveBlock(movingMapId: string, targetMapId: string, position: BlockMovePosition): boolean {
    if (!active) return false;
    if (!sourceMapIsCurrentFor(active)) {
      status.message = 'One moment, the page is still updating';
      return false;
    }
    const before = active.source;
    const result = moveMappedBlock(before, active.sourceMap, movingMapId, targetMapId, position, activeSourceSelectionIndex);
    if (!result) {
      status.message = 'This part cannot be moved further';
      return false;
    }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    shell.editor = result.selection;
    shell.selectedMapId = movingMapId;
    shell.selectedVisual = result.selection;
    void updateSource(result.source, true);
    status.message = 'Block moved';
    return true;
  }

  function deleteBlock(mapId: string): boolean {
    if (!active) return false;
    if (!sourceMapIsCurrentFor(active)) {
      status.message = 'One moment, the page is still updating';
      return false;
    }
    const before = active.source;
    const result = deleteMappedBlock(before, active.sourceMap, mapId, activeSourceSelectionIndex);
    if (!result) {
      status.message = 'This part cannot be deleted here. Use Raw.';
      return false;
    }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    shell.editor = result.selection;
    shell.selectedMapId = undefined;
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    void updateSource(result.source, true);
    status.message = 'Deleted. Undo brings it back.';
    return true;
  }

  function moveSelectedBlock(direction: 'up' | 'down') {
    if (!selectedSpan) return;
    const targetMapId = direction === 'up' ? selectedBlockMoveUpTarget : selectedBlockMoveDownTarget;
    if (!targetMapId) return;
    moveBlock(selectedSpan.mapId, targetMapId, direction === 'up' ? 'before' : 'after');
  }

  function recordSourceChange(
    tabId: string,
    before: string,
    after: string,
    beforeSelection: TextSelection,
    afterSelection: TextSelection,
    group?: string,
  ) {
    const history = sourceHistory.get(tabId) ?? [];
    sourceHistory.set(tabId, appendSourceHistory(history, before, after, beforeSelection, afterSelection, group));
    sourceRedoHistory.delete(tabId);
    boundSourceHistory([sourceHistory, sourceRedoHistory]);
  }

  function undoSourceChange() {
    if (!active) return;
    const history = sourceHistory.get(active.id) ?? [];
    const entry = history.at(-1);
    if (!entry || entry.after !== active.source) {
      status.message = 'Nothing to undo';
      return;
    }
    history.pop();
    sourceHistory.set(active.id, history);
    const redo = sourceRedoHistory.get(active.id) ?? [];
    redo.push(entry);
    sourceRedoHistory.set(active.id, redo);
    shell.editor = entry.beforeSelection;
    if (!renderedViewVisible) shell.caretRequest = { ...entry.beforeSelection };
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    const restored = restoreRenderedSnapshot(active.id, renderedSnapshotFor(active.id, entry.before));
    updateSource(entry.before, true, active.id, { render: restored ? 'none' : 'debounced', preserveRenderedMap: restored });
    status.message = 'Undone';
  }

  function redoSourceChange() {
    if (!active) return;
    const redo = sourceRedoHistory.get(active.id) ?? [];
    const entry = redo.at(-1);
    if (!entry || entry.before !== active.source) {
      status.message = 'Nothing to redo';
      return;
    }
    redo.pop();
    sourceRedoHistory.set(active.id, redo);
    const history = sourceHistory.get(active.id) ?? [];
    history.push(entry);
    sourceHistory.set(active.id, history);
    shell.editor = entry.afterSelection;
    if (!renderedViewVisible) shell.caretRequest = { ...entry.afterSelection };
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    const restored = restoreRenderedSnapshot(active.id, renderedSnapshotFor(active.id, entry.after));
    updateSource(entry.after, true, active.id, { render: restored ? 'none' : 'debounced', preserveRenderedMap: restored });
    status.message = 'Redone';
  }

  function nextRenderGeneration(tabId: string) {
    return renderController.nextGeneration(tabId);
  }

  function openFind() {
    if (!active) return;
    const selected = shell.editor.from !== shell.editor.to
      ? active.source.slice(shell.editor.from, shell.editor.to)
      : undefined;
    find.open(selected);
    void tick().then(() => {
      const input = document.getElementById('document-find');
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
      void revealFindMatch();
    });
  }

  function closeFind() {
    find.close();
  }

  function updateFindQuery(value: string) {
    find.setQuery(value);
    void revealFindMatch();
  }

  function handleFindKeydown(event: KeyboardEvent) {
    // Enter commits and Escape cancels an IME candidate; neither is a Find command.
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      moveFindMatch(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeFind();
    }
  }

  function handleSourceChange(changes: SourceDocumentChange[]) {
    if (!active) return;
    const nextSource = applySourceDocumentChanges(active.source, changes);
    if (nextSource === null) {
      status.message = 'The document changed. Try again.';
      return;
    }
    if (nextSource === active.source) return;
    const tab = active;
    const last = changes.at(-1)!;
    const shift = changes.slice(0, -1).reduce((sum, change) => sum + change.insert.length - (change.to - change.from), 0);
    const caret = last.from + shift + last.insert.length;
    recordSourceChange(tab.id, tab.source, nextSource, shell.editor, { from: caret, to: caret }, 'source-typing');
    updateSource(nextSource, true, tab.id, { render: 'debounced' });
  }

  function moveFindMatch(direction: 1 | -1) {
    if (!find.matches.length) return;
    find.move(direction);
    void revealFindMatch();
  }

  function replaceFindMatches(all: boolean) {
    if (!active || !find.query || !find.matches.length) return;
    const tab = active;
    const selectedMatches = all
      ? find.matches
      : [find.activeMatch ?? find.matches[0]].filter((match) => match !== undefined);
    const patches = selectedMatches.map((match) => ({
      baseSourceHash: 'find-replace',
      from: match.from,
      to: match.to,
      replacement: find.replacement,
    }));
    const applied = applySourcePatches(tab.source, 'find-replace', patches);
    if (!applied) {
      status.message = 'The document changed. Search again before replacing.';
      return;
    }
    const replacementSelection = applied.selections[0] ?? { from: 0, to: 0 };
    recordSourceChange(tab.id, tab.source, applied.source, shell.editor, replacementSelection, 'find-replace');
    shell.editor = replacementSelection;
    void updateSource(applied.source, true, tab.id, { render: 'debounced' });
    status.message = all
      ? `Replaced ${selectedMatches.length} ${selectedMatches.length === 1 ? 'match' : 'matches'}`
      : 'Replaced current match';
  }

  async function revealFindMatch() {
    await tick();
    const mapId = activeFindMapIds[0];
    if (!mapId) return;
    const element = mappedElementById(renderedPaneElement(), mapId);
    // Prefer the exact hit the reader painted; open any collapsed section around it.
    const target = reader.findTarget && element?.contains(reader.findTarget) ? reader.findTarget : element;
    if (target) {
      reader.reveal(target);
      scrollIntoViewRespectingMotion(target, 'center');
    }
  }

  async function handleEditorPaste(event: ClipboardEvent) {
    const pasteTab = active;
    if (!pasteTab || !event.clipboardData) return;
    const pasteTabId = pasteTab.id;
    const pasteSource = pasteTab.source;
    const pasteSelection = { ...shell.editor };
    const pasteAssetFolder = assetFolder;
    const image = [...event.clipboardData.files].find((file) => file.type.startsWith('image/'));
    if (image && isTauri) {
      event.preventDefault();
      const bytes = [...new Uint8Array(await image.arrayBuffer())];
      const extension = image.type.split('/')[1] || 'png';
      const staged = await saveClipboardImage(pasteTabId, bytes, extension, pasteAssetFolder);
      const applied = replaceSelectionInTab(
        pasteTabId,
        pasteSource,
        pasteSelection,
        `![Pasted image](${staged.relativePath})`,
      );
      if (!applied) {
        await discardStagedAsset(pasteTabId, staged.cleanupToken).catch(() => undefined);
        status.message = 'The document changed. Paste the picture again.';
        return;
      }
      await commitStagedAsset(pasteTabId, staged.cleanupToken);
      status.message = `Image saved to ${staged.relativePath}`;
      return;
    }
    const html = event.clipboardData.types.includes('text/html')
      ? event.clipboardData.getData('text/html')
      : '';
    if (html) {
      event.preventDefault();
      const plain = event.clipboardData.getData('text/plain');
      const converted = await htmlToMarkdown(html, markdownLineEnding(pasteSource), plain);
      // Words pasted into a sentence keep the space they were copied with.
      const lead = /^[ \u00a0]/.test(plain) ? ' ' : '';
      const trail = /[ \u00a0]$/.test(plain) ? ' ' : '';
      const now = store.get(pasteTabId);
      if (!now) return;
      // Typed on while it was being converted: it goes where the caret is now.
      const same = now.source === pasteSource;
      if (!same && store.activeId !== pasteTabId) return;
      if (replaceSelectionInTab(pasteTabId, now.source, same ? pasteSelection : { ...shell.editor }, `${lead}${converted}${trail}`)) status.message = 'Pasted with its formatting';
    }
    // Plain text is the editor's own business.
  }

  function droppedImageAlt(path: string): string {
    const name = path.split(/[\\/]/).pop() ?? 'image';
    const stem = name.replace(/\.[^.]+$/, '').replace(/[[\]\r\n]/g, '_').trim();
    return stem || 'image';
  }

  function sourceSelectionAtDrop(position: { x: number; y: number }): TextSelection {
    const fallback = shell.editor;
    const pane = renderedPaneElement();
    if (!active || !pane) return fallback;
    // Tauri reports a PhysicalPosition. Convert it to CSS pixels before
    // asking the webview which mapped object is under the pointer.
    const scale = window.devicePixelRatio || 1;
    const mapId = mappedElementAtPoint(pane, position.x / scale, position.y / scale)?.dataset.mapId;
    if (!mapId) return fallback;
    const selection = mappedSelectionFor(active, mapId);
    return selection ? { from: selection.to, to: selection.to } : fallback;
  }

  async function handleNativeAssetDrop(grants: { token: string; name: string }[], position: { x: number; y: number }) {
    const currentActive = active;
    const plan = planAssetDrop(grants, Boolean(currentActive));
    if (plan.kind === 'ignore') return;
    if (plan.kind === 'discard') {
      await discardUnusedAssetDropGrants(grants);
      status.message = plan.reason === 'no-document'
        ? 'Open a Markdown document before dropping an image'
        : 'Drop a PNG, JPEG, GIF, WebP, BMP, or AVIF image';
      return;
    }
    const imageGrant = plan.grant;
    void discardUnusedAssetDropGrants(plan.discard);
    if (!currentActive) return;
    const tabId = currentActive.id;
    const baseSource = currentActive.source;
    const dropAssetFolder = assetFolder;
    const insertion = sourceSelectionAtDrop(position);
    try {
      const info = await inspectDroppedImage(tabId, imageGrant.token, dropAssetFolder);
      if (info.alreadyInAssetFolder) {
        dialogs.assetDrop = { tabId, baseSource, assetFolder: dropAssetFolder, insertion, grant: imageGrant, info };
        status.message = `${info.name} is already in the pictures folder. Choose link or copy.`;
        return;
      }
      await finishNativeAssetDrop({ tabId, baseSource, assetFolder: dropAssetFolder, insertion, grant: imageGrant, info }, 'copy');
    } catch (error) {
      status.message = `Could not add dropped image: ${invokeErrorMessage(error)}`;
    }
  }

  async function discardUnusedAssetDropGrants(grants: { token: string; name: string }[]) {
    if (!isTauri) return;
    await Promise.all(grants.map(async (grant) => {
      try {
        await discardDroppedImage(grant.token);
      } catch {
        // A one-time grant may already have been consumed or expired.
      }
    }));
  }

  async function finishNativeAssetDrop(pending: PendingAssetDrop, mode: 'copy' | 'link') {
    const { tabId, baseSource, assetFolder: targetAssetFolder, insertion, grant, info } = pending;
    let staged: Awaited<ReturnType<typeof copyDroppedImage>> | null = null;
    try {
      let relativePath: string;
      if (mode === 'copy') {
        staged = await copyDroppedImage(tabId, grant.token, targetAssetFolder);
        relativePath = staged.relativePath;
      } else {
        relativePath = await linkDroppedImage(tabId, grant.token, targetAssetFolder);
      }
      const current = store.tabs.find((tab) => tab.id === tabId);
      if (!current || current.source !== baseSource) {
        if (staged) await discardStagedAsset(tabId, staged.cleanupToken).catch(() => undefined);
        status.message = mode === 'copy'
          ? `Copied ${relativePath}, but the document changed before it could be linked`
          : `Resolved ${relativePath}, but the document changed before it could be linked`;
        return;
      }
      const result = insertImage(current.source, insertion, droppedImageAlt(info.name), relativePath);
      recordSourceChange(tabId, current.source, result.source, insertion, result.selection);
      if (store.activeId === tabId) {
        shell.editor = result.selection;
        shell.selectedVisual = result.selection;
      }
      void updateSource(result.source, true, tabId);
      if (staged) await commitStagedAsset(tabId, staged.cleanupToken);
      status.message = mode === 'link' ? `Linked image ${relativePath}` : `Added image ${relativePath}`;
    } catch (error) {
      if (staged) await discardStagedAsset(tabId, staged.cleanupToken).catch(() => undefined);
      status.message = `Could not ${mode === 'link' ? 'link' : 'add'} image: ${invokeErrorMessage(error)}`;
    }
  }

  async function cancelNativeAssetDrop() {
    const pending = dialogs.assetDrop;
    dialogs.assetDrop = null;
    if (!pending || !isTauri) return;
    try {
      await discardDroppedImage(pending.grant.token);
    } catch {
      // The grant may already have expired; cancellation remains harmless.
    }
  }

  async function chooseNativeAssetDrop(mode: 'copy' | 'link') {
    const pending = dialogs.assetDrop;
    dialogs.assetDrop = null;
    if (!pending) return;
    await finishNativeAssetDrop(pending, mode);
  }

  async function consolidateReferencedImages() {
    if (!active) return;
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    if (consolidatingAssets) return;
    const tabId = active.id;
    const baseSource = active.source;
    const consolidationAssetFolder = assetFolder;
    const consolidationSelection = { ...shell.editor };
    consolidatingAssets = true;
    status.message = 'Checking pictures…';
    try {
      const result = await consolidateImages(tabId, baseSource, markdownProfile, consolidationAssetFolder);
      const current = store.tabs.find((tab) => tab.id === tabId);
      if (!current || current.source !== baseSource) {
        status.message = result.copied.length
          ? `Copied ${result.copied.length} image${result.copied.length === 1 ? '' : 's'}, but the document changed before links could be updated`
          : 'The document changed before image references could be checked';
        return;
      }
      if (result.source !== baseSource) {
        recordSourceChange(tabId, baseSource, result.source, consolidationSelection, consolidationSelection);
        void updateSource(result.source, true, tabId);
      }
      const parts = [];
      if (result.copied.length) parts.push(`copied ${result.copied.length}`);
      if (result.missing.length) parts.push(`${result.missing.length} missing`);
      if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
      status.message = parts.length
        ? `Image consolidation: ${parts.join(', ')}`
        : 'All local image references already use the asset folder';
    } catch (error) {
      status.message = `Could not gather the pictures: ${invokeErrorMessage(error)}`;
    } finally {
      consolidatingAssets = false;
    }
  }

  function replaceSelectionInTab(
    tabId: string,
    baseSource: string,
    selection: TextSelection,
    insert: string,
  ): boolean {
    const tab = store.tabs.find((item) => item.id === tabId);
    if (!tab || tab.source !== baseSource) {
      status.message = 'The document changed. Try again.';
      return false;
    }
    const before = tab.source;
    const applied = replaceExpectedText(
      before,
      selection,
      before.slice(selection.from, selection.to),
      insert,
    );
    if (!applied) {
      status.message = 'The document changed. Try again.';
      return false;
    }
    recordSourceChange(tabId, before, applied.source, selection, applied.selection);
    if (store.activeId === tabId) {
      // The caret goes after what was put in; left selected, the next letter would replace it.
      shell.editor = { from: applied.selection.to, to: applied.selection.to };
      shell.caretRequest = { ...shell.editor };
    }
    void updateSource(applied.source, true, tabId);
    return true;
  }

  function replaceSelection(insert: string): boolean {
    if (!active) return false;
    return replaceSelectionInTab(active.id, active.source, shell.editor, insert);
  }

  function insertBlock(kind: 'mermaid' | 'dot' | 'math') {
    if (!diagramInsertAvailable(kind, markdownProfile)) {
      status.message = diagramInsertUnavailableMessage(kind, markdownProfile);
      return;
    }
    const blocks = {
      mermaid: '\n```mermaid\nflowchart LR\n  A[Start] --> B[Next]\n```\n',
      dot: '\n```dot\ndigraph G {\n  A -> B\n}\n```\n',
      math: '\n$$\nE = mc^2\n$$\n',
    };
    // Ribbon inserts are source-range edits, not view-navigation commands.
    // Keep the user's current Rendered/Raw/Split choice; the source drawer
    // remains available through its own explicit control.
    replaceSelection(blocks[kind]);
  }

  /** What opening a document of another app (src/lib/convert) needs from this shell. */
  const importHost: ImportHost = {
    stack: dialogs.stack,
    get profile() { return markdownProfile; },
    get compatibilityTarget() { return compatibilityTarget; },
    get allowRemoteImages() { return remoteImagesEnabled; },
    get phone() { return phoneShell; },
    setStatus: (message) => { status.message = message; },
    openSaved: (grant) => openDocumentPath(grant.token),
    openUnsaved: (title, load) => opener.open({ loadingTitle: title, load, errorPrefix: 'Could not open document', status: { after: STATUS_READY }, track: false }),
  };

  async function importDocument(kind: 'html' | 'docx') {
    if (!isTauri) { status.message = 'This works in the installed app only'; return; }
    const selected = await pickImportPath(kind);
    if (selected) await importFile(selected.token, importHost);
  }

  async function validateReferenceSelection(source: string, selection: TextSelection): Promise<boolean> {
    const reference = parseReferenceOccurrence(source, selection, source[selection.from] === '!');
    if (!reference || !isTauri) return true;
    const byteOffset = (offset: number) => new TextEncoder().encode(source.slice(0, offset)).length;
    return validateReferenceEdit(source, { occurrenceFrom: byteOffset(selection.from), occurrenceTo: byteOffset(selection.to), definitionFrom: byteOffset(reference.definition.from), definitionTo: byteOffset(reference.definition.to), label: reference.definition.label });
  }

  async function applySourceEdit(patch: (source: string) => EditResult, preserveVisualSelection = false, keepCaret = false) {
    if (!active) return;
    const tabId = active.id;
    const before = active.source;
    const result = patch(before);
    const reference = parseReferenceOccurrence(before, shell.editor, before[shell.editor.from] === '!');
    if (reference && isTauri) {
      try {
        if (!await validateReferenceSelection(before, shell.editor)) {
          status.message = 'This link can only be changed in Raw';
          return;
        }
      } catch (error) { status.message = invokeErrorMessage(error); return; }
      if (active?.id !== tabId || active.source !== before) { status.message = 'The document changed. Try again.'; return; }
    }
    // The returned selection belongs to the edited source, not the pre-edit
    // source. Insertions at the end commonly place the caret beyond the old
    // length; validating against `before` would incorrectly reject them.
    if (!isValidSourceRange(result.source, result.selection.from, result.selection.to)) {
      status.message = 'That change could not be made here';
      return;
    }
    if (result.source === before) { status.message = 'Select the text to format, or place the caret in a word'; return; }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    if (keepCaret || writing) shell.caretRequest = { ...result.selection };
    void updateSource(result.source, true);
    shell.editor = result.selection;
    if (preserveVisualSelection) shell.selectedVisual = result.selection;
    status.message = '';
  }

  function saveActive(): Promise<void> {
    const id = store.activeId;
    if (!id) return Promise.resolve();
    autosave.forget(id);
    return saveTab(id).then((saved) => {
      if (!saved) return;
      autosave.resume(id);
      autosaveHeld.delete(id);
    });
  }

  /** Resolves true when the text reached the disk. `quiet` saves say nothing unless they fail. */
  function saveTab(id: string, quiet = false): Promise<boolean> {
    const existing = pendingSaves.get(id);
    if (existing) return existing;
    const pending = performSave(id, quiet).finally(() => pendingSaves.delete(id));
    pendingSaves.set(id, pending);
    return pending;
  }

  async function performSave(id: string, quiet: boolean): Promise<boolean> {
    // Let the last keystroke reach the tab before taking the text to save.
    await tick();
    const tab = store.tabs.find((entry) => entry.id === id);
    if (!tab) return false;
    if (!tab.dirty) {
      if (!quiet) status.message = 'Everything is saved';
      return true;
    }
    if (!isTauri) return false;
    if (isUntitledDocumentId(tab.id)) {
      await saveActiveAs(tab.id);
      return false;
    }
    const tabId = tab.id;
    const sourceAtSave = tab.source;
    const revisionAtSave = tab.revision;
    try {
      const result = await saveDocument(tabId, revisionAtSave, sourceAtSave);
      const latest = store.tabs.find((item) => item.id === tabId);
      const stillAtSavedSource = latest?.source === sourceAtSave;
      if (stillAtSavedSource) {
        recoveryController.cancelTimer(tabId);
      }
      store.tabs = store.tabs.map((item) => (item.id === tabId
        ? {
          ...item,
          revision: result.revision,
          meta: { ...result.meta, profile: markdownProfile },
          dirty: !stillAtSavedSource,
          savedSource: sourceAtSave,
        }
        : item));
      if (stillAtSavedSource) void clearRecovery(tabId);
      if (!quiet) status.message = 'Saved';
      return true;
    } catch (error) {
      const parsed = parseInvokeError(error);
      if (parsed.kind === 'Conflict') {
        dialogs.conflict = { tabId, diskSource: parsed.detail.diskSource, currentRevision: parsed.detail.currentRevision, diskMeta: parsed.detail.diskMeta };
        status.message = 'Not saved: the file was changed by another app';
      } else {
        status.message = parsed.kind === 'Message' ? parsed.detail : 'Not saved: the file was changed by another app';
      }
      return false;
    }
  }

  function saveActiveAs(id = store.activeId): Promise<void> {
    if (!id) return Promise.resolve();
    const existing = pendingSaveAs.get(id);
    if (existing) return existing;
    const pending = performSaveActiveAs(id).finally(() => pendingSaveAs.delete(id));
    pendingSaveAs.set(id, pending);
    return pending;
  }

  async function performSaveActiveAs(id: string) {
    const tab = store.tabs.find((item) => item.id === id);
    if (!tab) return;
    if (!isTauri) { status.message = 'This works in the installed app only'; return; }
    const tabId = tab.id;
    try {
      const selected = await pickSavePath(isUntitledDocumentId(tab.id) ? `${untitledFileName(tab.title)}.${settings.newDocumentType}` : (tab.meta.fileName || `${tab.title}.md`));
      if (!selected) return;
      // The native picker and Save As IPC are both await points. Resolve the
      // source again after the picker so a tab switch or edit cannot cause an
      // older snapshot to replace newer in-memory work.
      const latestBeforeSave = store.tabs.find((item) => item.id === tabId);
      if (!latestBeforeSave) return;
      const sourceAtSave = latestBeforeSave.source;
      const document = await saveDocumentAs(tabId, selected.token, sourceAtSave, markdownProfile, compatibilityTarget);
      const latestAfterSave = store.tabs.find((item) => item.id === tabId);
      if (!latestAfterSave) {
        // The tab was closed while native I/O was in flight. Keep the newly
        // saved document discoverable. A same-path Save As reuses the same
        // native ID, so closing it here would leave the new tab without a
        // native document record.
        if (document.id === tabId) void clearRecovery(tabId);
        else void closeDocument(tabId);
        cacheRenderedSnapshot(document.id, document.source, document);
        store.tabs = [...store.tabs, asOpenTab(document)];
        rememberOpenedDocument(document.meta.path);
        status.message = 'Saved';
        return;
      }
      if (latestAfterSave.source !== sourceAtSave) {
        if (document.id === tabId) {
          // A same-path Save As wrote the older snapshot to disk while the
          // user continued editing. Update only the disk baseline and native
          // revision; never replace the newer in-memory source or duplicate
          // the tab ID.
          store.tabs = store.tabs.map((item) => item.id === tabId
            ? { ...item, meta: document.meta, revision: document.revision, savedSource: sourceAtSave, dirty: true }
            : item);
          rememberOpenedDocument(document.meta.path);
          status.message = 'Saved. What you typed since is still here.';
          return;
        }
        // The new file is still a valid user-requested snapshot, but the
        // original tab changed while native I/O was in flight. Keep both
        // documents visible instead of clobbering the newer source. The old
        // runtime state and recovery snapshot remain owned by that tab.
        cacheRenderedSnapshot(document.id, document.source, document);
        store.tabs = [...store.tabs, asOpenTab(document)];
        rememberOpenedDocument(document.meta.path);
        status.message = 'Saved as a new file. What you typed since is still here.';
        return;
      }
      const previousTabId = tabId;
      releaseTabRuntimeState(previousTabId);
      store.renameInHistory(previousTabId, document.id);
      store.replace(tabId, asOpenTab(document));
      shell.clear();
      store.activeId = document.id;
      cacheRenderedSnapshot(document.id, document.source, document);
      rememberOpenedDocument(document.meta.path);
      void clearRecovery(previousTabId);
      if (document.id !== previousTabId) void closeDocument(previousTabId);
      status.message = 'Saved as a new file';
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  /**
   * Re-read a document from disk and replace the open tab. Both the explicit
   * Reload command and the conflict dialog's "Reload Disk Version" use this one
   * path, so they clear the same per-tab state (render timers, history,
   * snapshots, recovery) and report the same outcomes.
   */
  async function reloadFromDisk(
    tabId: string,
    options: { loadingTitle: string; cancelMessage: string; stillValid: () => boolean; onCommit?: () => void },
  ) {
    const observed = store.get(tabId);
    if (!observed || !isTauri) return;
    const loadingGeneration = loading.begin(options.loadingTitle);
    try {
      const fresh = await readDocument(tabId, markdownProfile, compatibilityTarget);
      const current = store.get(tabId);
      if (!current || current.source !== observed.source || current.revision !== observed.revision || !options.stillValid()) {
        status.message = options.cancelMessage;
        return;
      }
      if (!await loading.prepareCommit(loadingGeneration, fresh)) return;
      options.onCommit?.();
      if (store.activeId === tabId) shell.clear();
      clearSourceRenderTimer(tabId);
      nextRenderGeneration(tabId);
      sourceHistory.delete(tabId);
      sourceRedoHistory.delete(tabId);
      renderedSnapshots.delete(tabId);
      cacheRenderedSnapshot(tabId, fresh.source, fresh);
      recoveryController.cancelTimer(tabId);
      store.replace(tabId, asOpenTab(fresh));
      void clearRecovery(tabId);
      status.message = 'Reloaded from disk';
      await loading.finishCommit(loadingGeneration);
    } catch (error) {
      status.message = `Could not reload the file: ${invokeErrorMessage(error)}`;
    } finally {
      loading.finish(loadingGeneration);
    }
  }

  function reloadTab(tabId: string, expectedExternalGeneration?: number) {
    return reloadFromDisk(tabId, {
      loadingTitle: 'Reloading document…',
      cancelMessage: 'Reload cancelled because the document changed while it was being read',
      stillValid: () => expectedExternalGeneration === undefined
        || externalChangeGenerations.get(tabId) === expectedExternalGeneration,
    });
  }

  async function keepMine() {
    const resolution = dialogs.conflict;
    if (!resolution || !isTauri) return;
    const generation = externalChangeGenerations.get(resolution.tabId);
    try {
      await keepVersion(resolution.tabId, resolution.diskSource);
      const adopted = await adoptDiskRevision(resolution.tabId);
      if (!isCurrentConflict(resolution)
        || (generation !== undefined && externalChangeGenerations.get(resolution.tabId) !== generation)) {
        status.message = 'The file changed again. Compare once more.';
        return;
      }
      store.update(resolution.tabId, (tab) => ({ ...tab, revision: adopted.revision, meta: { ...adopted.meta, profile: markdownProfile } }));
      dialogs.conflict = null;
      autosaveHeld.delete(resolution.tabId);
      autosave.resume(resolution.tabId);
      autosave.schedule(resolution.tabId);
      status.message = 'Kept your version. The other one is under Earlier versions.';
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  async function reloadFromConflict() {
    const resolution = dialogs.conflict;
    if (!resolution) return;
    // What the user wrote is kept as an earlier version, so neither choice loses anything.
    const mine = store.get(resolution.tabId)?.source;
    if (mine !== undefined) await keepVersion(resolution.tabId, mine).catch(() => undefined);
    await reloadFromDisk(resolution.tabId, {
      loadingTitle: 'Opening the other version…',
      cancelMessage: 'You kept typing, so your version stays',
      stillValid: () => isCurrentConflict(resolution),
      onCommit: () => { dialogs.conflict = null; },
    });
  }

  function requestReloadActive() {
    const tab = active;
    if (!tab) {
      status.message = 'Open a document first';
      return;
    }
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    if (isUntitledDocumentId(tab.id)) {
      status.message = 'Save this document first';
      return;
    }
    if (tab.dirty) {
      dialogs.reloadTabId = tab.id;
      return;
    }
    void reloadTab(tab.id);
  }

  async function confirmReload() {
    const tabId = dialogs.reloadTabId;
    dialogs.closeReload();
    if (tabId) await reloadTab(tabId);
  }

  function isCurrentConflict(expected: NonNullable<typeof dialogs.conflict>): boolean {
    const conflict = dialogs.conflict;
    return conflict?.tabId === expected.tabId
      && conflict.currentRevision === expected.currentRevision
      && conflict.diskSource === expected.diskSource;
  }

  function closeTab(id: string) {
    void closeTabWhenSaved(id);
  }

  async function closeTabWhenSaved(openId: string) {
    const id = await nameWhenSaved(openId);
    if (store.get(id)?.dirty) dialogs.closeTabId = id;
    else await completeCloseTab(id);
  }

  async function completeCloseTab(id: string) {
    autosave.forget(id);
    autosave.resume(id);
    autosaveHeld.delete(id);
    try {
      await recoveryController.clear(id);
      if (isTauri) await closeDocument(id);
    } catch (error) {
      status.message = `Could not close document: ${invokeErrorMessage(error)}`;
      return;
    }
    clearSourceRenderTimer(id);
    releaseTabRuntimeState(id);
    if (dialogs.conflict?.tabId === id) dialogs.conflict = null;
    if (dialogs.reloadTabId === id) dialogs.closeReload();
    if (dialogs.selectedRecoveryId === id) dialogs.selectedRecoveryId = undefined;
    const wasActive = store.activeId === id;
    // `remove` also scrubs the tab from back/forward history and picks the
    // neighbour to the left as the next visible tab.
    store.remove(id);
    if (!store.activeId) {
      shell.clear();
      showWelcome = true;
    } else if (wasActive) {
      shell.clear();
    }
  }

  function confirmCloseTab() {
    const id = dialogs.closeTabId;
    dialogs.closeTabId = undefined;
    if (id) void completeCloseTab(id);
  }

  function selectTab(id: string) {
    if (store.activeId !== id) shell.clear();
    store.activate(id);
    showWelcome = false;
  }

  function goBack() {
    if (!store.canGoBack) return;
    shell.clear();
    store.goBack();
  }

  function goForward() {
    if (!store.canGoForward) return;
    shell.clear();
    store.goForward();
  }

  function handleSearch(value: string) {
    searchQuery = value;
    window.clearTimeout(searchTimer);
    const operation = ++searchGeneration;
    const requestedWorkspace = workspace;
    const query = value.trim();
    if (!requestedWorkspace || !query || !isTauri) {
      searchResults = [];
      return;
    }
    searchTimer = window.setTimeout(async () => {
      try {
        const results = await searchWorkspace(requestedWorkspace.id, query);
        if (operation !== searchGeneration || workspace?.id !== requestedWorkspace.id || searchQuery.trim() !== query) return;
        searchResults = results;
      } catch (error) {
        if (operation === searchGeneration) status.message = `Search did not work: ${invokeErrorMessage(error)}`;
      }
    }, 220);
  }

  async function openSearchResult(result: SearchResult) {
    const requestedWorkspace = workspace;
    if (!requestedWorkspace) return;
    await opener.open({
      loadingTitle: 'Opening search result…',
      load: () => openWorkspaceDocument(requestedWorkspace.id, result.relativePath, markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not open search result',
      isStale: () => workspace?.id !== requestedWorkspace.id,
      afterMounted: (document) => {
        rightPanel = 'outline';
        const currentSource = store.get(document.id)?.source ?? document.source;
        const lines = Array.from(currentSource.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g));
        const lineIndex = Math.max(0, Math.min(result.line - 1, lines.length - 1));
        const from = lines[lineIndex]?.index ?? 0;
        setDocumentView('read');
        shell.editor = { from, to: from + (lines[lineIndex]?.[0].replace(/[\r\n]+$/, '').length ?? 0) };
        revealRenderedSourceOffset(sourceSpanLookup, from);
      },
    });
  }

  function handleLink(target: string) {
    const origin = active;
    if (!origin) return;
    const [path = '', fragment] = target.split('#', 2);
    if (!path && fragment) return void scrollToHeading(fragment, origin.id);
    void opener.open({
      loadingTitle: 'Opening linked document…',
      load: () => openDocumentLink(origin.id, path, markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not open linked document',
      afterMounted: (document) => {
        if (fragment) void scrollToHeading(fragment, document.id);
      },
    });
  }

  function openLinkTarget(target: string) {
    if (/^(https?:\/\/|mailto:|tel:)/i.test(target)) {
      void openExternalTarget(target);
      return;
    }
    handleLink(target);
  }

  function focusLink(link: LinkInfo) {
    if (!active || !link.mapId) {
      status.message = 'One moment, the page is still updating';
      return;
    }
    const selection = mappedSelectionFor(active, link.mapId);
    if (!selection) {
      status.message = 'One moment, the page is still updating';
      return;
    }
    if (!setViewMode('split')) return;
    shell.selectedMapId = link.mapId;
    shell.selectedVisual = selection;
    shell.editor = selection;
    status.message = '';
  }

  async function scrollToHeading(fragment: string, expectedTabId?: string) {
    const tabId = expectedTabId ?? active?.id;
    if (!tabId || store.activeId !== tabId) return;
    if (mode === 'source') {
      setViewMode('split');
      await tick();
    }
    if (store.activeId !== tabId) return;
    const tab = store.get(tabId);
    if (!tab) return;
    const target = decodeURIComponent(fragment).trim().toLowerCase();
    const normalizedTarget = target.replace(/^user-content-/, '');
    const expectedHeading = tab.headings.find((heading) => heading.slug.toLowerCase() === normalizedTarget);
    const element = headingElements(renderedPaneElement()).find((heading) => {
      const id = heading.id.toLowerCase();
      return id === target || id === normalizedTarget || id === `user-content-${normalizedTarget}` || (expectedHeading !== undefined && heading.textContent?.trim() === expectedHeading.text);
    });
    if (element) {
      activeHeadingSlug = expectedHeading?.slug ?? element.id;
      // The reader session owns deliberate navigation: it opens folded ancestors, lands the heading on
      // the reading line and marks the scroll as intentional so a stale source selection cannot pull
      // the view back to it (seen on Android: the last selected block won over the chosen heading).
      if (reader.scrollToHeading(element.id)) return;
      // A heading inside a collapsed section opens its ancestors first.
      reader.reveal(element);
      scrollIntoViewRespectingMotion(element, 'start');
    }
  }

  async function copyRendered() {
    if (!active) return;
    status.message = await writeClipboardText(active.source)
      ? 'Copied Markdown source'
      : 'Clipboard access was unavailable';
  }

  function openExport(format: ExportFormat = 'slate') {
    if (!active) return;
    if (!isTauri) { status.message = 'This works in the installed app only'; return; }
    fileActions.open({ kind: 'export', format });
  }

  /** Writes the open document, including unsaved edits, to a file that needs nothing else. */
  async function exportActiveDocument(format: ExportFormat, includeRemote: boolean): Promise<BundleReport | null> {
    const id = active?.id;
    if (!id) return null;
    const selected = await pickExportPath(`${exportName(id)}.${format}`, format);
    // The dialog is an await point: export what the document holds now.
    const tab = store.get(id);
    if (!selected || !tab) return null;
    return writeExport(tab, selected.token, format, includeRemote);
  }

  async function shareActiveDocument(format: ShareFormat, includeRemote: boolean): Promise<BundleReport | null> {
    const tab = active;
    if (!tab) return null;
    const { token } = await beginShare(`${exportName(tab.id)}.${format}`);
    const report = await writeExport(store.get(tab.id) ?? tab, token, format, includeRemote);
    await shareExported();
    return report;
  }

  /** The document's file name without its extension, or its title before it has one. */
  function exportName(id: string): string {
    const tab = store.get(id);
    return (isUntitledDocumentId(id) ? tab?.title : tab?.meta.fileName.replace(/\.[^.]+$/u, '')) || 'Document';
  }

  async function writeExport(tab: { id: string; title: string; source: string }, token: string, format: ExportFormat | ShareFormat, includeRemote: boolean): Promise<BundleReport> {
    const id = tab.id;
    if (format === 'md') {
      await writeTextExport(token, tab.source);
      return { embedded: 0, skipped: [] };
    }
    if (format !== 'html') return exportTextpack(id, token, tab.source, includeRemote, markdownProfile);
    const { html, report } = await standaloneHtml(tab, includeRemote);
    await writeTextExport(token, html);
    return report;
  }

  /** The document as one page that needs nothing else. `paper` ignores the theme. */
  async function standaloneHtml(tab: { id: string; title: string; source: string }, includeRemote: boolean, paper = false) {
    const rendered = await renderSource(tab.source, markdownProfile, tab.id, compatibilityTarget, { skipFilesystemLint: true });
    const { buildStandaloneHtml } = await import('./lib/html-export');
    return buildStandaloneHtml({
      documentId: tab.id,
      title: tab.title,
      html: rendered.html,
      headingSlugs: rendered.headings.map((heading) => heading.slug),
      profile: markdownProfile,
      includeRemote,
      paper,
    });
  }

  function undoFromMenu() {
    if (!active) return;
    void tick().then(undoSourceChange);
  }

  function redoFromMenu() {
    if (!active) return;
    void tick().then(redoSourceChange);
  }

  function handleMenuAction(action: string) {
    registry.runMenu(action);
  }

  function openKeyboardContextMenu(event: KeyboardEvent) {
    if (contextMenu) return;
    const focused = event.target instanceof HTMLElement
      ? event.target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const mappedTarget = mappedElementFor(focused);
    let mapId = mappedTarget?.dataset.mapId;
    // CodeMirror's source editor does not carry rendered map attributes.
    // Resolve its current caret/selection through the same source-map path
    // used by pointer context menus so keyboard invocation remains block-aware.
    if (!mapId && active && focused?.closest('.editor-host, .cm-editor')) {
      mapId = sourceMapIdAtPosition(active.source, active.sourceMap, shell.editor.from, shell.editor.to) ?? undefined;
    }
    const anchor = mappedTarget ?? focused;
    const rect = anchor?.getBoundingClientRect();
    const x = rect ? rect.left + Math.min(rect.width / 2, 24) : window.innerWidth / 2;
    const y = rect ? rect.bottom + 4 : window.innerHeight / 2;
    const sourceTarget = !mappedTarget && active && focused?.closest('.editor-host, .cm-editor')
      ? sourceContextTargetAtPosition(active.source, active.sourceMap, shell.editor.from, shell.editor.to) ?? undefined
      : undefined;
    openContextMenu(x, y, mapId, sourceTarget);
  }

  /** Escape closes one layer per press: dialog, context menu, reader focus, Find. */
  function handleEscape(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape') return false;
    // Escape cancels an IME composition; it must not also close the UI.
    if (event.isComposing) return false;
    if (dialogs.stack.closeTop()) {
      // The dialog owns this key press; stop the platform from also cancelling it.
      event.preventDefault();
    } else if (contextMenu) {
      contextMenu = null;
    } else if (readerFullscreen) {
      event.preventDefault();
      exitReaderFullscreen();
    } else if (layout.sidebarsAreDrawers && (!leftCollapsed || !rightCollapsed)) {
      closeDrawers();
    } else if (find.show) {
      closeFind();
    }
    return true;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (handleEscape(event)) return;
    // While a modal is open (or a shutdown/update is in flight) the shell
    // below it must not react to shortcuts.
    if (dialogs.stack.hasNative || dialogs.shutdownBusy || dialogs.shutdownConfirm || updater.installing) return;
    registry.runKey(event);
  }

  function handleTablistKeydown(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    const tablist = target.closest('[role="tablist"]');
    if (!(tablist instanceof HTMLElement)) return;
    const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])')];
    if (!tabs.length) return;
    const current = Math.max(0, tabs.indexOf(target));
    const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (current + direction + tabs.length) % tabs.length;
    event.preventDefault();
    const nextTab = tabs[next];
    if (!nextTab) return;
    nextTab.focus();
    nextTab.click();
  }

  function handleContextMenuKeydown(event: KeyboardEvent) {
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    const items = [...target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      contextMenu = null;
      return;
    }
    if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const direction = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (Math.max(0, current) + direction + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  }

  function openGithub() {
    return openExternal(PROJECT_GITHUB_URL, 'Could not open GitHub');
  }

  function promptDefaultMarkdownApp() {
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    dialogs.defaultApp = true;
  }

  async function confirmDefaultMarkdownApp() {
    dialogs.defaultApp = false;
    try {
      const result = await requestDefaultMarkdownApp(true);
      status.message = result.message;
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  function openProjectLink(url: string, label: string) {
    return openExternal(url, `Could not open ${label}`);
  }

  /** Open a URL in the default browser, reporting `failure` when that is not possible. */
  async function openExternal(url: string, failure: string) {
    if (!await openExternalUrl(url)) status.message = failure;
  }

  /** Copy text and report `success`, or the shared clipboard-unavailable message. */
  async function copyText(text: string, success: string): Promise<boolean> {
    const copied = await writeClipboardText(text);
    status.message = copied ? success : 'Clipboard access was unavailable';
    return copied;
  }

  function handleContextMenu(event: MouseEvent) {
    const action = pressActionFor(event, isAndroidWebview());
    if (action === 'system') return;
    event.preventDefault();
    if (action === 'nothing') return;
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-map-id]')
      : null;
    const mapId = target?.dataset.mapId;
    const linkOrImage = event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement | HTMLImageElement>('a[href], img[src]')
      : null;
    const contextTarget = linkOrImage && mapId
      ? {
        kind: linkOrImage.tagName.toLowerCase() === 'a' ? 'link' as const : 'image' as const,
        target: linkOrImage.getAttribute(linkOrImage.tagName.toLowerCase() === 'a' ? 'href' : 'src') ?? '',
        mapId,
      }
      : undefined;
    if (action === 'target-menu' && !contextTarget) return;
    openContextMenu(event.clientX, event.clientY, mapId, contextTarget);
  }

  function handleSourceContextMenu(from: number, to: number, clientX: number, clientY: number) {
    if (!active) {
      openContextMenu(clientX, clientY);
      return;
    }
    const mapId = sourceMapIdAtPosition(active.source, active.sourceMap, from, to);
    const target = sourceContextTargetAtPosition(active.source, active.sourceMap, from, to) ?? undefined;
    openContextMenu(clientX, clientY, mapId ?? undefined, target);
  }

  function openContextMenu(x: number, y: number, mapId?: string, target?: SourceContextTarget) {
    const focused = document.activeElement;
    contextMenuReturnFocus = focused instanceof HTMLElement && focused !== document.body
      ? focused
      : undefined;
    if (mapId && active) {
      const selection = mappedSelectionFor(active, mapId);
      if (selection) shell.selectBlock(mapId, selection);
    }
    // First clamp with an estimate so the menu appears near the pointer, then
    // re-clamp against its measured size once it is mounted.
    const estimate = { width: 220, height: mapId ? 460 : (active ? 290 : 230) };
    const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
    const placed = clampMenuPosition({ x, y }, estimate, viewport());
    contextMenu = { ...placed, mapId, target };
    void tick().then(() => {
      const element = contextMenuElement();
      if (element && contextMenu) {
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const measured = clampMenuPosition({ x, y }, { width: rect.width, height: rect.height }, viewport());
          if (measured.x !== contextMenu.x || measured.y !== contextMenu.y) {
            contextMenu = { ...contextMenu, ...measured };
          }
        }
      }
      focusElementById('context-menu-first-item');
    });
  }

  function handleShellClick(event: MouseEvent) {
    const target = event.target;
    if (contextMenu && (!(target instanceof Element) || !target.closest('.context-menu'))) contextMenu = null;
  }

  async function copySelection() {
    const resolved = contextCopyText(window.getSelection()?.toString() ?? '', active?.source, shell.editor);
    if (!resolved) {
      status.message = 'Open a document or select text to copy';
      return;
    }
    await copyText(resolved.text, resolved.kind === 'rendered-selection'
      ? 'Copied selected text'
      : resolved.kind === 'source-selection'
        ? 'Copied Markdown selection'
        : 'Copied Markdown source');
  }

  async function copyContextContent() {
    await copySelection();
    contextMenu = null;
  }

  async function copyContextText() {
    const mapId = contextMenu?.mapId;
    const target = mapId ? mappedElementById(renderedPaneElement(), mapId) : null;
    const text = target?.textContent?.trim();
    if (!text) {
      status.message = 'There is no text to copy here';
      contextMenu = null;
      return;
    }
    await copyText(text, 'Copied rendered text');
    contextMenu = null;
  }

  function selectContextSpan(): TextSelection | null {
    if (!active || !contextMenu?.mapId) return null;
    const selection = mappedSelectionFor(active, contextMenu.mapId);
    if (!selection) {
      status.message = 'One moment, the page is still updating';
      contextMenu = null;
      return null;
    }
    shell.selectedMapId = contextMenu.mapId;
    shell.selectedVisual = selection;
    shell.editor = selection;
    return selection;
  }

  async function copyContextMarkdown() {
    if (!active || !selectContextSpan()) return;
    await copyText(active.source.slice(shell.editor.from, shell.editor.to), 'Copied the Markdown object');
    contextMenu = null;
  }

  async function copyContextFenceCode() {
    const selection = selectContextSpan();
    if (!active || !selection || (contextSpan?.kind !== 'code_block' && contextSpan?.kind !== 'diagram')) return;
    const raw = active.source.slice(selection.from, selection.to);
    const body = fencedCodeBody(raw);
    if (body === null) {
      status.message = 'This code block can only be copied in Raw';
      contextMenu = null;
      return;
    }
    await copyText(body, 'Copied code from the Markdown fence');
    contextMenu = null;
  }

  async function copyContextValue(value: string, label: string) {
    await copyText(value, `Copied ${label}`);
    contextMenu = null;
  }

  function openIssueLearnMore(url: string) {
    return openExternal(url, 'Could not open the compatibility guidance');
  }

  function contextOpenLink() {
    const contextTarget = contextMenu?.target;
    const target = contextTarget?.target
      ?? (contextSpan?.kind === 'link' ? contextSpan.attrs.target : contextSpan?.kind === 'image' ? contextSpan.attrs.src : undefined);
    contextMenu = null;
    if (typeof target !== 'string' || !target) return;
    if (/^(https?:\/\/|mailto:|tel:)/i.test(target)) {
      void openExternalTarget(target);
    } else if (contextTarget?.kind !== 'image') {
      handleLink(target);
    }
  }

  function openExternalTarget(target: string) {
    return openExternal(target, 'Could not open this URL in the default browser');
  }

  function contextCopyHeadingLink() {
    if (!active || contextSpan?.kind !== 'heading') return;
    const headingSpans = spansOfKinds(active.sourceMap, (kind) => kind === 'heading')
      .sort((left, right) => left.sourceByteStart - right.sourceByteStart);
    const headingIndex = headingSpans.findIndex((span) => span.mapId === contextSpan?.mapId);
    const slug = headingIndex >= 0 ? active.headings[headingIndex]?.slug : undefined;
    if (!slug) {
      status.message = 'One moment, the page is still updating';
      contextMenu = null;
      return;
    }
    void copyContextValue(`#${slug}`, 'the heading link');
  }

  function contextRevealSource() {
    const mapId = contextMenu?.mapId;
    contextMenu = null;
    if (mapId) revealMapInSource(mapId);
  }

  async function contextRevealAsset() {
    const target = contextSpan?.kind === 'image' ? contextSpan.attrs.src : undefined;
    const documentId = active?.id;
    contextMenu = null;
    if (!documentId || typeof target !== 'string' || !target.trim()) {
      status.message = 'This picture is not a file on this device';
      return;
    }
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    try {
      await revealAsset(documentId, target);
      status.message = 'Shown in the file manager';
    } catch (error) {
      status.message = `Could not show the file: ${invokeErrorMessage(error)}`;
    }
  }

  async function contextReplaceImage() {
    const span = contextSpan;
    const tab = active;
    if (!tab || !span || span.kind !== 'image') {
      contextMenu = null;
      return;
    }
    const baseSource = tab.source;
    const tabId = tab.id;
    const mapId = span.mapId;
    const replacementAssetFolder = assetFolder;
    contextMenu = null;
    if (!isTauri) {
      status.message = 'This works in the installed app only';
      return;
    }
    try {
      const grant = await pickImagePath();
      if (!grant) {
        status.message = 'Image replacement cancelled';
        return;
      }
      const staged = await copySelectedImage(tabId, grant.token, replacementAssetFolder);
      const relativePath = staged.relativePath;
      const current = store.tabs.find((item) => item.id === tabId);
      if (!current || current.source !== baseSource) {
        await discardStagedAsset(tabId, staged.cleanupToken).catch(() => undefined);
        status.message = `Copied ${relativePath}, but the document changed before it could be linked`;
        return;
      }
      const currentSpan = mappedSpanForId(current.sourceMap, mapId);
      const currentSelection = currentSpan
        ? mappedSelectionFor(current, mapId)
        : null;
      if (!currentSpan || !currentSelection) {
        await discardStagedAsset(tabId, staged.cleanupToken).catch(() => undefined);
        status.message = `Copied ${relativePath}, but the original image is no longer present`;
        return;
      }
      const parsedImage = parseImageObject(current.source, currentSelection, { kind: currentSpan.kind });
      if (!await validateReferenceSelection(current.source, currentSelection)) {
        await discardStagedAsset(tabId, staged.cleanupToken);
        status.message = 'This picture can only be changed in Raw';
        return;
      }
      if (store.tabs.find((tab) => tab.id === tabId)?.source !== current.source) { await discardStagedAsset(tabId, staged.cleanupToken); return; }
      const result = updateImageObject(
        current.source,
        currentSelection,
        {
          alt: parsedImage?.alt ?? String(currentSpan.attrs.alt ?? ''),
          url: relativePath,
          title: parsedImage?.title ?? String(currentSpan.attrs.title ?? ''),
          width: parsedImage?.width ?? String(currentSpan.attrs.width ?? ''),
          height: parsedImage?.height ?? String(currentSpan.attrs.height ?? ''),
          align: parsedImage?.align ?? (currentSpan.attrs.align === 'left'
            || currentSpan.attrs.align === 'center'
            || currentSpan.attrs.align === 'right' ? currentSpan.attrs.align : 'inline'),
        },
        { kind: currentSpan.kind },
      );
      if (result.source === current.source) {
        await discardStagedAsset(tabId, staged.cleanupToken).catch(() => undefined);
        status.message = `Copied ${relativePath}, but this picture can only be changed in Raw`;
        return;
      }
      recordSourceChange(tabId, current.source, result.source, currentSelection, result.selection);
      if (store.activeId === tabId) {
        shell.editor = result.selection;
        shell.selectedVisual = result.selection;
      }
      void updateSource(result.source, true, tabId);
      await commitStagedAsset(tabId, staged.cleanupToken);
      status.message = `Replaced image with ${relativePath}`;
    } catch (error) {
      status.message = `Could not replace image: ${invokeErrorMessage(error)}`;
    }
  }

  function contextChangeHeading(level: number) {
    if (!selectContextSpan()) return;
    void applySourceEdit((current) => applyHeadingLevel(current, shell.editor, level));
    contextMenu = null;
  }

  function contextOpenBlockTab() {
    if (!selectContextSpan()) return;
    ribbonFocusTab = 'Block';
    contextMenu = null;
    status.message = '';
  }

  function contextEditBlock() {
    if (!selectContextSpan()) return;
    ribbonFocusTab = 'Block';
    contextMenu = null;
    status.message = '';
  }

  function contextDeleteBlock() {
    const selection = selectContextSpan();
    if (!selection) return;
    void applySourceEdit((current) => ({
      source: `${current.slice(0, selection.from)}${current.slice(selection.to)}`,
      selection: { from: selection.from, to: selection.from },
    }));
    contextMenu = null;
  }

  function contextDuplicateBlock() {
    const selection = selectContextSpan();
    if (!active || !selection) return;
    const raw = active.source.slice(selection.from, selection.to);
    if (!raw) return;
    const lineBreak = active.meta.lineEnding === 'CRLF' ? '\r\n' : active.meta.lineEnding === 'CR' ? '\r' : '\n';
    const separator = contextSpan?.kind === 'heading' || /(?:\r\n|\r|\n)/.test(raw)
      ? `${lineBreak}${lineBreak}`
      : '';
    void applySourceEdit((current) => {
      const insertion = `${separator}${raw}`;
      const from = selection.to;
      return {
        source: `${current.slice(0, from)}${insertion}${current.slice(from)}`,
        selection: { from: from + separator.length, to: from + separator.length + raw.length },
      };
    });
    contextMenu = null;
  }

  function applyTableEdit(action: TableEditAction, mapId?: string) {
    const context = active && mapId
      ? tableSelectionContext(active.source, active.sourceMap, mapId, activeSourceSelectionIndex)
      : selectedTableContext;
    if (!active || !context) {
      status.message = 'Put the cursor in a table first';
      return;
    }
    const result = editGfmTable(active.source, context.tableSelection, action, {
      rowIndex: context.rowIndex,
      columnIndex: context.columnIndex,
    });
    if (!result) {
      status.message = 'This table can only be edited in Raw';
      return;
    }
    void applySourceEdit(() => result);
  }

  function contextUnlink() {
    const selection = selectContextSpan();
    if (!active || !selection) return;
    const raw = active.source.slice(selection.from, selection.to);
    const labelEnd = raw.indexOf('](');
    if (!raw.startsWith('[') || labelEnd <= 0) {
      status.message = 'This link can only be removed in Raw';
      contextMenu = null;
      return;
    }
    const label = raw.slice(1, labelEnd);
    const applied = replaceExpectedText(active.source, selection, raw, label);
    if (!applied) {
      status.message = 'The document changed. Try again.';
      contextMenu = null;
      return;
    }
    recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
    shell.editor = applied.selection;
    shell.selectedVisual = applied.selection;
    void updateSource(applied.source, true);
    status.message = 'Link removed';
    contextMenu = null;
  }

  async function restoreSelectedRecovery() {
    const recoveryId = dialogs.selectedRecoveryId;
    if (!recoveryId || !isTauri) return;
    const alreadyOpen = store.get(recoveryId);
    if (alreadyOpen?.dirty) {
      status.message = 'Save or close what you are editing first';
      return;
    }
    try {
      const document = await restoreRecovery(recoveryId, markdownProfile, compatibilityTarget);
      const recovered = asOpenTab(document, {
        dirty: true,
        savedSource: `__disk__:${document.revision}`,
      });
      if (store.has(document.id)) store.replace(document.id, recovered);
      else store.append(recovered);
      store.activate(document.id);
      rememberOpenedDocument(document.meta.path);
      showWelcome = false;
      dialogs.recoveryItems = dialogs.recoveryItems.filter((item) => item.documentId !== recoveryId);
      dialogs.selectedRecoveryId = dialogs.recoveryItems[0]?.documentId;
      status.message = 'Restored unsaved edits from recovery';
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  async function discardAllRecovery() {
    if (!isTauri) return;
    try {
      for (const { documentId } of [...dialogs.recoveryItems]) {
        await discardRecovery(documentId);
        dialogs.recoveryItems = dialogs.recoveryItems.filter((item) => item.documentId !== documentId);
      }
    } catch (error) { dialogs.recoveryError = invokeErrorMessage(error); }
    dialogs.selectedRecoveryId = dialogs.recoveryItems[0]?.documentId;
  }

  async function discardSelectedRecovery() {
    const recoveryId = dialogs.selectedRecoveryId;
    if (!recoveryId || !isTauri) return;
    try {
      await discardRecovery(recoveryId);
      dialogs.recoveryItems = dialogs.recoveryItems.filter((item) => item.documentId !== recoveryId);
      dialogs.selectedRecoveryId = dialogs.recoveryItems[0]?.documentId;
    } catch (error) { dialogs.recoveryError = invokeErrorMessage(error); }
  }

  function handlePaletteKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!filteredPaletteCommands.length) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      paletteIndex = (paletteIndex + delta + filteredPaletteCommands.length) % filteredPaletteCommands.length;
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const command = filteredPaletteCommands[paletteIndex];
      if (!command) return;
      closePalette();
      command[1]();
    }
  }

  // ---------------------------------------------------------------------------
  // Context objects for child components: DocumentSurface receives one `model`
  // (getters, so every field keeps its own fine-grained dependency) and one
  // `actions` bag instead of eighty individual props; the application dialogs
  // receive `dialogActions`. The props MarkdownView and MarkdownEditor receive
  // are unchanged.
  // ---------------------------------------------------------------------------
  const headingSlugs = $derived(active?.headings.map((heading) => heading.slug) ?? []);
  /** Markdown to HTML for one drawn piece of the writing page, remembered while it stays the same. */
  const drawnFragments = new Map<string, Promise<string>>();
  function renderFragment(markdown: string): Promise<string> {
    const id = active?.id;
    const definitions = /\]\[|\[\]/.test(markdown)
      ? (active?.source.match(/^ {0,3}\[[^\]^][^\]]*\]:.*$/gm) ?? []).join('\n') : '';
    const text = definitions ? `${markdown}\n\n${definitions}` : markdown;
    const key = `${id}\n${markdownProfile}\n${text}`;
    const known = drawnFragments.get(key);
    if (known) return known;
    const drawn = renderSource(text, markdownProfile, undefined, 'none', { skipFilesystemLint: true }).then((result) => result.html);
    drawnFragments.set(key, drawn);
    drawn.catch(() => drawnFragments.delete(key));
    if (drawnFragments.size > 400) drawnFragments.delete(drawnFragments.keys().next().value!);
    return drawn;
  }
  // Titles and first words for the home screen, read again whenever it comes into view.
  let recentPreviews = $state.raw<DocumentPreview[]>([]);
  $effect(() => {
    if (!isTauri || (active && !showWelcome) || !recentDocuments.length) return;
    void getRecentPreviews().then((found) => { if (Array.isArray(found)) recentPreviews = found; }, () => undefined);
  });

  const surfaceModel: DocumentSurfaceModel = {
    get showWelcome() { return showWelcome; },
    get recentDocuments() { return welcomeRecents(recentDocuments, library.pinned); },
    get recentPreviews() { return recentPreviews; },
    find,
    get editing() { return editing; },
    get writing() { return writing; },
    fragments: {
      get documentId() { return active?.id ?? ''; },
      get profile() { return markdownProfile; },
      get allowRemoteImages() { return remoteImagesEnabled; },
      render: renderFragment,
    },
    get sourceViewVisible() { return sourceViewVisible; },
    get splitViewVisible() { return splitViewVisible; },
    get effectiveViewMode() { return effectiveViewMode; },
    get renderedViewVisible() { return renderedViewVisible; },
    get renderedViewBusy() { return renderedViewBusy; },
    get sourceEditorMounted() { return sourceEditorMounted; },
    get readerFullscreen() { return readerFullscreen; },
    get loading() { return loading.state; },
    get previewError() { return previewError; },
    get markdownProfile() { return markdownProfile; },
    get spellcheckEnabled() { return spellcheckEnabled; },
    get sourceReadOnly() { return phoneShell && !editing; },
    spellcheckLocale,
    get completionPaths() { return completionPaths; },
    get remoteImagesEnabled() { return remoteImagesEnabled; },
    get findMapIds() { return findMapIds; },
    get activeFindMapIds() { return activeFindMapIds; },
    get headingSlugs() { return headingSlugs; },
    get hoveredMapIds() { return hoveredMapIds; },
    get selectedMapIds() { return selectedMapIds; },
    get hoveredSourceSelection() { return hoveredSourceSelection; },
    get externalSourceSelection() { return externalSourceSelection; },
    get caretRequest() { return shell.caretRequest; },
    get renderedMirrorSelection() { return renderedMirrorSelection; },
    get mirrorSourceSelection() { return mirrorSourceSelection; },
    get sourceSelectionActive() { return shell.sourceActive; },
    get compatibilityTarget() { return compatibilityTarget; },
    get compatibilitySummary() { return compatibilitySummary; },
  };
  const surfaceActions: DocumentSurfaceActions = {
    openFile: () => void openFile(),
    newDocument: () => void newDocument(),
    openTour: () => void newDocument(TOUR),
    get showVersions() { return hasVersions ? showVersions : undefined; },
    openFolder: () => void openFolder(),
    openCloud: () => void fileActions.openCloud(),
    get openLibrary() { return isTauri || workspace ? () => void showLibrary() : undefined; },
    get quickNote() { return isTauri || workspace ? () => void quickNote() : undefined; },
    libraryName: () => (!workspace || workspace.library ? 'My documents' : 'Library'),
    openRecent: (path) => void openRecent(path),
    retryPreview: () => void retryPreview(),
    copySource: () => void copyRendered(),
    exportDocument: () => openExport(),
    revealCompatibilityIssues: () => revealIssues('compatibility'),
    toggleReaderFullscreen,
    findKeydown: handleFindKeydown,
    findQuery: updateFindQuery,
    findReplacement: (value) => { find.replacement = value; },
    findCaseSensitive: (checked) => find.setCaseSensitive(checked),
    findMove: moveFindMatch,
    findClose: closeFind,
    findReplace: () => replaceFindMatches(false),
    findReplaceAll: () => replaceFindMatches(true),
    mapReady: handleRenderedMapReady,
    mapHover: updateVisualHover,
    mapSelect: updateVisualSelection,
    revealSource: revealMapInSource,
    openLink: openLinkTarget,
    openMedia: openMediaPreview,
    sourceHover: updateSourceHover,
    sourceContextMenu: handleSourceContextMenu,
    sourceChange: handleSourceChange,
    sourceSelection: updateSelection,
    sourcePaste: (event) => void handleEditorPaste(event),
    sourceSlashCommand: handleSourceSlashCommand,
    sourceFormat: formatEditorSelection,
    editorReady: () => { void revealFindMatch(); },
  };
  const dialogActions: AppDialogActions = {
    cancelCloseTab: () => { dialogs.closeTabId = undefined; },
    confirmCloseTab,
    cancelReload: () => dialogs.closeReload(),
    confirmReload: () => void confirmReload(),
    cancelAssetDrop: () => void cancelNativeAssetDrop(),
    chooseAssetDrop: (choice) => void chooseNativeAssetDrop(choice),
    cancelDefaultApp: () => { dialogs.defaultApp = false; },
    confirmDefaultApp: () => void confirmDefaultMarkdownApp(),
    closeAbout: () => { dialogs.about = false; },
    keepMine: () => void keepMine(),
    reloadFromConflict: () => void reloadFromConflict(),
    restoreRecovery: () => void restoreSelectedRecovery(),
    discardRecovery: () => void discardSelectedRecovery(),
    discardAllRecovery: () => void discardAllRecovery(),
    retryRecovery: () => void retryRecovery(),
    dismissRecoveryError: () => { dialogs.recoveryError = undefined; },
    cancelShutdown: () => { dialogs.shutdownConfirm = false; },
    finishShutdown: (choice) => void finishShutdown(choice),
    openGithub: () => void openGithub(),
    openProjectLink: (url, label) => void openProjectLink(url, label),
    checkForUpdates: () => void updater.check({ manual: true }),
  };
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) void flushAutosave(); }} />
<svelte:window onblur={() => void flushAutosave()} onkeydown={handleKeydown} oncontextmenu={handleContextMenu} onpointerdown={handleShellClick} />

<div class="app-shell" class:reader-fullscreen={readerFullscreen} aria-busy={workspaceLoading || dialogs.shutdownBusy} inert={dialogs.blocking || updater.installing || dialogs.legacyOverlayOpen}>
  <AppToolbar
    workspaceName={workspace?.name ?? 'No folder open'}
    documentPath={active?.meta.path ?? workspace?.displayPath ?? 'No folder open'}
    documentTitle={active?.title}
    documentSubtitle={activeSubtitle}
    documentCount={store.tabs.length}
    dirty={active ? needsSaving(active) : false}
    saveState={!active || view.choice === 'read' || !savesItself(active) ? '' : active.dirty ? 'Saving…' : 'Saved'}
    canGoBack={store.canGoBack}
    canGoForward={store.canGoForward}
    paletteShortcut={platformPaletteShortcut}
    editShortcut={platformEditShortcut}
    editing={editing}
    hasActiveDocument={Boolean(active)}
    onBack={goBack}
    onForward={goForward}
    onOpenPalette={() => { quickOpenOpen = true; }}
    onToggleEditing={toggleEditing}
    onOpenSettings={() => (dialogs.settings = true)}
    view={view.choice}
    splitAllowed={layout.splitAllowed}
    onViewChange={setDocumentView}
    onOpenMenu={openAppMenu}
    onOpenSwitcher={() => { documentSwitcherOpen = true; }}
    onSave={() => void saveActive()}
  />

  {#if updater.showBanner && updater.pending && updater.checkState === 'available'}
    <UpdateBanner
      version={formatVersionLabel(updater.pending.version)}
      onInstall={() => updater.promptInstall()}
      onDismiss={() => updater.dismissBanner()}
    />
  {/if}

  {#if !phoneShell}
    <DocumentTabs
      tabs={shownTabs}
      activeId={store.activeId}
      onSelect={selectTab}
      onClose={closeTab}
      onNew={() => void newDocument()}
      panelId="view-mode-panel"
    />
  {/if}

  <!-- Phones show the formatting bar only while editing; Raw is a reading view there. -->
  {#if active && EditorRibbon && (editing || (!phoneShell && (mode === 'source' || mode === 'split')))}
    <EditorRibbon
      selection={shell.editor}
      source={active.source}
      profile={markdownProfile}
      blockSelection={selectedBlockSelection ?? shell.editor}
      selectedText={active.source.slice(shell.editor.from, shell.editor.to)}
      selectedBlockKind={selectedSpan?.kind ?? ''}
      selectedBlockAttrs={selectedSpan?.attrs ?? {}}
      tableSelection={selectedTableSelection ?? undefined}
      tableRowIndex={selectedTableRowIndex}
      tableColumnIndex={selectedTableColumnIndex}
      tableBodyRowCount={selectedTableBodyRowCount}
      tableColumnCount={selectedTableColumnCount}
      insertRequest={insertDialogRequest}
      insertPlace={visualInsertPlace}
      onPickImage={isTauri ? pickDocumentImage : undefined}
      editing={editing}
      dirty={needsSaving(active)}
      savesItself={savesItself(active)}
      onUndo={undoFromMenu}
      onRedo={redoFromMenu}
      onApply={(patch, options) => applySourceEdit(patch, false, options?.keepCaret)}
      onTableEdit={applyTableEdit}
      onSave={saveActive}
      onFind={openFind}
      onIssues={() => revealIssues('all')}
      blockMoveUpTarget={selectedBlockMoveUpTarget}
      blockMoveDownTarget={selectedBlockMoveDownTarget}
      onMoveBlockUp={() => moveSelectedBlock('up')}
      onMoveBlockDown={() => moveSelectedBlock('down')}
      focusTab={ribbonFocusTab}
      onFocusTabConsumed={() => (ribbonFocusTab = undefined)}
      onInsertRequestConsumed={(token) => {
        if (insertDialogRequest?.token === token) insertDialogRequest = null;
      }}
    />
  {/if}

  {#if readerFullscreen && active}
    <ReaderFullscreenBar
      title={active.title}
      summary={reader.summary}
      hasOutline={active.headings.length > 0}
      onFind={() => openFind()}
      onOutline={() => { outlineSheetOpen = true; }}
      onOpenSettings={() => { dialogs.settings = true; }}
      leftCollapsed={leftCollapsed}
      rightCollapsed={rightCollapsed}
      onToggleLeft={() => setLeftCollapsed(!leftCollapsed)}
      onToggleRight={() => setRightCollapsed(!rightCollapsed)}
      onExit={exitReaderFullscreen}
    />
  {/if}

  <div class="workspace-grid" class:left-collapsed={leftCollapsed} class:right-collapsed={rightCollapsed}>
    {#if layout.sidebarsAreDrawers && (!leftCollapsed || !rightCollapsed)}
      <button class="drawer-scrim" type="button" tabindex="-1" aria-label="Close sidebar" onclick={closeDrawers}></button>
    {/if}
    <WorkspaceSidebar
      panel={leftPanel}
      workspace={workspace}
      scanDepth={scanDepth}
      treeScanning={treeScanning}
      searchQuery={searchQuery}
      searchResults={searchResults}
      onPanelChange={(panel) => (leftPanel = panel)}
      onTablistKeydown={handleTablistKeydown}
      onCollapse={() => (leftCollapsed = true)}
      onDepthChange={(depth) => { wholeWorkspace = false; void changeScanDepth(depth); }}
      onShowLibrary={() => void showLibrary()}
      onRefresh={() => { if (workspace) void changeScanDepth(scanDepth); }}
      onOpenTreeNode={openTreeNode}
      onOpenFolder={() => void openFolder()}
      onFileMenu={(node, x, y) => { contextMenu = null; fileActions.menu = { node, x, y }; }}
      onRenameFile={(node) => fileActions.open({ kind: 'rename', node })}
      onTrashFile={(node) => fileActions.open({ kind: 'trash', node })}
      onNewFile={() => newFromTemplate()}
      onSearch={handleSearch}
      onOpenSearchResult={openSearchResult}
      recentDocuments={recentDocuments}
      activeDocumentPath={active?.meta.path ?? ''}
      openingRecentPath={openingRecentPath}
      onOpenRecent={(path) => void openRecent(path)}
      onRemoveRecent={removeRecentDocument}
      onClearRecent={clearRecentDocuments}
      onOpenFile={() => void openFile()}
      onNotice={(message) => { status.message = message; }}
    />

    <DocumentSurface active={active ?? null} model={surfaceModel} actions={surfaceActions} />

    <InspectorSidebar
      backlinks={backlinks.items}
      backlinksStatus={backlinks.status}
      onBacklink={openSearchResult}
      panel={rightPanel}
      open={!rightCollapsed}
      active={active ?? null}
      activeHeadingSlug={reader.activeHeading ?? activeHeadingSlug}
      issues={visibleIssues}
      editing={editing}
      issueFilter={issueFilter}
      compatibilityTarget={compatibilityTarget}
      compatibilityIssueCount={activeCompatibilityIssues.length}
      onPanelChange={(panel) => (rightPanel = panel)}
      onTablistKeydown={handleTablistKeydown}
      onCollapse={() => (rightCollapsed = true)}
      onHeading={(slug) => { if (layout.sidebarsAreDrawers) closeDrawers(); void scrollToHeading(slug); }}
      onLink={focusLink}
      onOpenLink={openLinkTarget}
      onIssue={revealIssue}
      onFixIssue={fixIssue}
      onLearnMore={(url) => void openIssueLearnMore(url)}
      onIssueFilterChange={(filter) => (issueFilter = filter)}
    />

    {#if leftCollapsed && !phoneShell}
      <button class="sidebar-restore left-restore" type="button" aria-label="Files — expand left sidebar" title="Show files" onclick={() => setLeftCollapsed(false)}><span class="restore-glyph" aria-hidden="true"></span><span class="restore-label">Files</span><span class="restore-chevron" aria-hidden="true"><Icon name="chevronRight" size={14} strokeWidth={2} /></span></button>
    {/if}
    {#if rightCollapsed && !phoneShell}
      <button class="sidebar-restore right-restore" type="button" aria-label="Inspect — expand right sidebar" title="Show outline and inspector" onclick={() => setRightCollapsed(false)}><span class="restore-chevron" aria-hidden="true"><Icon name="chevronRight" size={14} strokeWidth={2} /></span><span class="restore-label">Inspect</span><span class="restore-glyph" aria-hidden="true"></span></button>
    {/if}
  </div>

  <footer class="bottom-bar" class:no-document={!active} class:slim={phoneShell} class:quiet={status.ready} class:toasting={!phoneShell && toastShown}>
    {#if !phoneShell}
    {#if effectiveViewMode === 'split'}
      <button id="split-link-toggle" class="split-link-toggle" type="button" aria-pressed={splitLink.enabled} title={splitLink.enabled ? 'Link scrolling is on: both panes scroll together' : 'Link scrolling is off: the panes scroll separately'} onclick={() => splitLink.toggle()}><Icon name="link" size={14} /><span>Link scrolling</span></button>
    {/if}
    {/if}
    <div class="status-bar">
      <span class="status-live" class:ready={status.ready} aria-hidden="true"></span>
      <span class="status-message" aria-live="polite" aria-atomic="true">{status.message}</span>
      <span class="status-spacer"></span>
      {#if updater.checkState === 'available' && updater.pending && !updater.showBanner}
        <button type="button" class="status-update" onclick={() => updater.promptInstall()}>
          Update {formatVersionLabel(updater.pending.version)}
        </button>
      {/if}
      {#if active && metrics.value}<span class="status-meta">{metrics.value.words.toLocaleString()} {metrics.value.words === 1 ? 'word' : 'words'}</span>{/if}
    </div>
  </footer>
</div>

{#if appMenuOpen}
  <AppMenuDrawer menu={appMenuState} actions={appMenuActions} onClose={() => { appMenuOpen = false; }} />
{/if}
{#if outlineSheetOpen && active}
  <OutlineSheet
    headings={active.headings}
    activeSlug={reader.activeHeading ?? activeHeadingSlug}
    onSelect={(slug) => void scrollToHeading(slug)}
    onClose={() => { outlineSheetOpen = false; }}
  />
{/if}
{#if documentSwitcherOpen}
  <DocumentSwitcherSheet
    tabs={shownTabs}
    activeId={store.activeId}
    onSelect={selectTab}
    onCloseDocument={closeTab}
    onNew={() => void newDocument()}
    onOpenFile={() => void openFile()}
    onClose={() => { documentSwitcherOpen = false; }}
  />
{/if}

{#if workspaceLoading}
  <div class="workspace-loading" role="status" aria-live="polite"><span class="loading-spinner" aria-hidden="true"></span><span>Opening workspace…</span></div>
{/if}

{#if !phoneShell && dropPrompt}
  <DropOverlay prompt={dropPrompt} />
{/if}

{#if !phoneShell}
  <Toast message={status.message} onDismiss={() => { status.message = STATUS_READY; }} />
{/if}

<ContextMenu
  contextMenu={contextMenu}
  contextSpan={contextSpan}
  contextTarget={contextMenu?.target ?? null}
  hasActiveDocument={Boolean(active)}
  sheet={layout.kind !== 'regular' && isAndroidWebview()}
  onKeydown={handleContextMenuKeydown}
  onCopyContextContent={copyContextContent}
  onCopyContextMarkdown={copyContextMarkdown}
  onCopyContextText={copyContextText}
  onCopyContextFenceCode={copyContextFenceCode}
  onCopyContextValue={copyContextValue}
  onOpenLink={contextOpenLink}
  onCopyHeadingLink={contextCopyHeadingLink}
  onReplaceImage={() => void contextReplaceImage()}
  onRevealAsset={() => void contextRevealAsset()}
  onChangeHeading={contextChangeHeading}
  onOpenBlockTab={contextOpenBlockTab}
  onEditBlock={contextEditBlock}
  onDeleteBlock={contextDeleteBlock}
  onDuplicateBlock={contextDuplicateBlock}
  onRevealSource={contextRevealSource}
  onUnlink={contextUnlink}
  onOpenSettings={() => { contextMenu = null; dialogs.settings = true; }}
  onOpenAbout={() => { contextMenu = null; dialogs.about = true; }}
  onOpenFile={() => { contextMenu = null; void openFile(); }}
  onOpenFolder={() => { contextMenu = null; void openFolder(); }}
  onRenderedView={() => { contextMenu = null; setViewMode('rendered'); }}
  onSourceView={() => { contextMenu = null; setViewMode('source'); }}
/>
{#if mediaPreview}
  <MediaPreview media={mediaPreview} onClose={closeMediaPreview} />
{/if}
{#if libraryOpen && LibraryScreen && workspace}
  <LibraryScreen
    {workspace}
    actions={fileActions}
    noteType={settings.newDocumentType}
    {revealLabel}
    onOpen={(relativePath) => void openLibraryDocument(relativePath)}
    onNotice={(message) => { status.message = message; }}
    onOpenFolder={phoneShell ? undefined : () => void openFolder()}
    onBackup={() => void showBackup()}
    onClose={() => { libraryOpen = false; }}
  />
{/if}
{#if dialogs.recent}
  <RecentDocuments
    paths={recentDocuments}
    openingPath={openingRecentPath}
    onClose={() => dialogs.closeRecent()}
    onOpen={openRecent}
    onRemove={removeRecentDocument}
    onClear={clearRecentDocuments}
    onOpenFile={() => { dialogs.closeRecent(); void openFile(); }}
  />
{/if}
{#if quickOpenOpen}
  <QuickOpen
    items={buildQuickOpenItems({ pinned: library.pinned, recent: recentDocuments, workspace })}
    onOpen={(item) => void openQuickOpenItem(item)}
    onClose={() => { quickOpenOpen = false; }}
    commands={(query) => registry.paletteEntries(query, isMac)}
    findText={workspace ? (query) => (workspace ? searchWorkspace(workspace.id, query) : Promise.resolve([])) : undefined}
    onOpenText={(result) => { quickOpenOpen = false; void openSearchResult(result); }}
    onMissing={() => { status.message = 'That file has moved or been deleted. Remove its pin from Recent.'; }}
  />
{/if}
{#if reader.shortcutsOpen}
  <ReaderShortcuts onClose={() => { reader.shortcutsOpen = false; }} onOpenSettings={() => { reader.shortcutsOpen = false; dialogs.settings = true; }} />
{/if}
{#if reader.pendingExternalLink}
  <ExternalLinkConfirm
    url={reader.pendingExternalLink}
    onCancel={() => { reader.pendingExternalLink = null; }}
    onOpen={() => { const url = reader.pendingExternalLink; reader.pendingExternalLink = null; if (url) void openExternalTarget(url); }}
  />
{/if}
{#if dialogs.palette}
  <CommandPalette
    commands={filteredPaletteCommands}
    query={paletteQuery}
    index={paletteIndex}
    onQueryChange={(value) => { paletteQuery = value; paletteIndex = 0; }}
    onKeydown={handlePaletteKeydown}
    onSelect={(action) => { closePalette(); action(); }}
    onClose={closePalette}
  />
{/if}

{#if dialogs.versionsTabId && active?.id === dialogs.versionsTabId}
  {@const tabId = dialogs.versionsTabId}
  <VersionsDialog documentId={tabId} title={active.title} fragments={surfaceModel.fragments} onRestore={(source) => restoreVersion(tabId, source)} onClose={() => { dialogs.versionsTabId = undefined; }} />
{/if}

{#if dialogs.settings}
  <SettingsModal
    hasActiveDocument={Boolean(active)}
    consolidatingAssets={consolidatingAssets}
    onClose={() => (dialogs.settings = false)}
    onCompatibilityTargetChange={changeCompatibilityTarget}
    onScanDepthChange={(depth) => void changeScanDepth(depth)}
    onRemoteImagesChange={(enabled) => { settings.setRemoteImages(enabled); if (!enabled) mediaPreview = null; }}
    onConsolidate={() => void consolidateReferencedImages()}
    onMakeDefault={promptDefaultMarkdownApp}
  />
{/if}

<AppDialogs {updater} {appVersion} actions={dialogActions} />
{#if fileActions.menu && !libraryOpen}
  {#key fileActions.menu}
    <FileMenu
      node={fileActions.menu.node}
      x={fileActions.menu.x}
      y={fileActions.menu.y}
      actions={fileActions}
      {revealLabel}
      pinned={Boolean(workspace) && library.isPinned(workspaceFilePath(workspace?.displayPath ?? '', fileActions.menu.node.relativePath))}
      onOpen={openTreeNode}
      onTogglePin={(node) => { if (workspace) void library.setWorkspacePinned(workspace, node.relativePath, !library.isPinned(workspaceFilePath(workspace.displayPath, node.relativePath))); }}
    />
  {/key}
{/if}
{#if fileActions.dialog}
  {#await import('./components/FileDialogs.svelte') then { default: FileDialogs }}
    {#if fileActions.dialog}
      {#key fileActions.dialog.kind}
        <FileDialogs dialog={fileActions.dialog} actions={fileActions} {workspace} onOpenFrom={openFromCloud} />
      {/key}
    {/if}
  {/await}
{/if}
