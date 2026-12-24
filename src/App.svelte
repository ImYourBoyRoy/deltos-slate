<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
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
  import { VIEW_MODE_LABELS } from './lib/view-labels';
  import OutlineSheet from './components/OutlineSheet.svelte';
  import { BackGuard, windowBackGuardHost } from './lib/back-guard';
  import { isAndroidWebview, setImmersive } from './lib/android-chrome';
  import RecentDocuments from './components/RecentDocuments.svelte';
  import ReaderShortcuts from './components/ReaderShortcuts.svelte';
  import QuickOpen from './components/QuickOpen.svelte';
  import { buildQuickOpenItems, welcomeRecents, type QuickOpenItem } from './lib/library';
  import { library, reopenLastWorkspace } from './lib/library.svelte';
  import { armSilentResume } from './lib/reader-session';
  import ExternalLinkConfirm from './components/ExternalLinkConfirm.svelte';
  import { reader } from './lib/reader-state.svelte';
  import WorkspaceSidebar from './components/WorkspaceSidebar.svelte';
  import InspectorSidebar from './components/InspectorSidebar.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import CommandPalette from './components/CommandPalette.svelte';
  import SettingsModal from './components/SettingsModal.svelte';
  import AppDialogs from './components/AppDialogs.svelte';
  import MediaPreview from './components/MediaPreview.svelte';
  import ReaderFullscreenBar from './components/ReaderFullscreenBar.svelte';
  import { analyzeMarkdownAsync, applyIssueFix, mergeFilesystemIssues, mergeLocalIssues } from './lib/document-diagnostics';
  import { applyFormatting, type EditResult, type FormatAction, type TextSelection } from './lib/formatting';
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
    readDocument,
    readImportGrant,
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
    setWindowTitle,
  } from './lib/ipc';
  import { windowTitleFor } from './lib/window-title';
  import type { CompatibilityTarget, FileNode, Issue, LinkInfo, PathGrant, RenderedSource, SearchResult, SourceMap, ViewMode, WorkspaceInfo, MarkdownProfile } from './lib/types';
  import { htmlToMarkdown, plainTextPaste } from './lib/clipboard';
  import { applySourceDocumentChanges, type SourceDocumentChange } from './lib/source-sync';
  import { escapeHtml, isUntitledDocumentId, openWithFailureMessage } from './lib/app-utils';
  import { renderedSelectionForSource, sourceSelectionMapResolution } from './lib/selection-bridge';
  import { buildSourceSelectionIndex, type SourceSelectionIndex } from './lib/source-selection-index';
  import { sourceContextTargetAtPosition, sourceMapIdAtPosition, type SourceContextTarget } from './lib/source-context';
  import { mappedSpanForId, utf8ByteOffsetToUtf16 } from './lib/source-map';
  import { spansOfKinds } from './lib/span-table';
  import { applyMappedSourcePatch, applySourcePatches, isValidSourceRange } from './lib/source-patch';
  import { applyVisualDraftPatch } from './lib/visual-draft';
  import {
    mappingSourceFor,
    nextDraftState,
    sourceMapIsCurrentFor,
    type VisualDraftState,
  } from './lib/document-revision';
  import {
    applyTabSourceUpdate,
    tabDirtyAfterSourceChange,
    visualDraftHistoryCommit,
  } from './lib/document-tab-revision';
  import {
    cacheRenderedSnapshot as cacheRenderedSnapshotInCache,
    renderedSnapshotFor as renderedSnapshotForCache,
    restoreRenderedSnapshot as restoreRenderedSnapshotInCache,
  } from './lib/rendered-snapshot-cache';
  import { editGfmTable, editGfmTableCell, tableSelectionContext, type TableEditAction } from './lib/table-edit';
  import { deleteMappedBlock, isMovableRootBlockKind, mappedBlockMoveTargets, moveMappedBlock, type BlockMovePosition } from './lib/block-move';
  import { EMPTY_VISUAL_MAP_ID, markdownForSimpleVisualBlock, type SimpleVisualBlockKind } from './lib/visual-edit';
  import { detailsSummaryPatch } from './lib/details-edit';
  import { fencedCodeBody } from './lib/fence';
  import { insertSlashCommand, slashCommandAvailable, slashCommandInsertKind, type SlashCommand } from './lib/slash';
  import { diagramInsertAvailable, diagramInsertUnavailableMessage } from './lib/markdown-profile';
  import { appendSourceHistory, boundSourceHistory, type SourceHistoryEntry } from './lib/source-history';
  import type { VisualStructurePatch } from './lib/visual-structure';
  import { persistRecentDocumentPaths, readAssetFolderSetting, readCompatibilityTarget, readEditingEnabledSetting, readRecentDocumentPaths } from './lib/app-settings';
  import { compatibilityStatus, issuesForCompatibilityTarget } from './lib/compatibility';
  import { PROJECT_GITHUB_URL } from './lib/project-links';
  import { normalizeRecentDocumentPaths, recentDocumentSummary, rememberRecentDocument, removeRecentDocumentPath } from './lib/recent-documents';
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
    blurVisualEditor,
    clampMenuPosition,
    contextMenuElement,
    focusElementById,
    hasPendingVisualEdit as hasPendingVisualEditIn,
    headingElements,
    mappedElementAtPoint,
    mappedElementById,
    mappedElementFor,
    pendingVisualEditor,
    renderedPaneElement,
    sourcePaneElement,
    visualEditorFor,
    visualEditorIsComposing,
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
  let sourceVisible = $derived(view.sourceVisible);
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
  let visualResetToken = $state(0);
  let previewError = $state<string | undefined>();
  let EditorRibbon = $state<typeof import('./components/EditorRibbon.svelte').default>();
  let ribbonLoading = false;
  let incrementalCommitMapId = $state<string | undefined>();
  let incrementalCommitSourceRange = $state<TextSelection | undefined>();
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
  const pendingSaves = new Map<string, Promise<void>>();
  const pendingSaveAs = new Map<string, Promise<void>>();
  const recoveryController = new DocumentRecoveryController({
    read: (id) => store.get(id),
    save: (tab) => isTauri ? saveRecovery(tab.id, tab.source, tab.revision) : Promise.resolve(),
    clear: (id) => isTauri ? clearNativeRecovery(id) : Promise.resolve(),
    onError: (error) => { dialogs.recoveryError = `Recovery snapshot failed: ${invokeErrorMessage(error)}`; },
  });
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
    flushPendingVisualEdit: () => flushPendingVisualEdit(),
    settleSaves: async () => { await Promise.all([...pendingSaves.values(), ...pendingSaveAs.values()]); },
    nextTick: () => tick(),
    drainRecovery: (tabIds) => recoveryController.drain(tabIds),
  });

  // One pipeline for every "open a document" entry point (picker, startup,
  // Open Recent, tree, search, link, New Document).
  const opener = new DocumentOpener({
    tabs: store,
    loading,
    flushPendingVisualEdit: () => flushPendingVisualEdit(),
    setStatus: (message) => { status.message = message; },
    clearPaneSelection: () => shell.clear(),
    cacheSnapshot: (tabId, source, rendered) => cacheRenderedSnapshot(tabId, source, rendered),
    beforeCommit: (_document, { enterEditing }) => {
      // Decide read/edit before the document becomes active so Back never sees a phantom edit layer.
      if (!enterEditing && !editsOnOpenFor(layout.kind, settings.openIn)) settings.editing = false;
      // The welcome state opens both sidebars for the first document the user
      // picks; documents reached from an already open workspace leave them be.
      if (enterEditing && showWelcome && !active && !layout.sidebarsAreDrawers) {
        leftCollapsed = false;
        rightCollapsed = false;
      }
    },
    afterCommit: (document, { enterEditing, track }) => {
      showWelcome = false;
      // Reader-first: documents open to the rendered reader unless Settings says "Editing view"
      // (and the window is roomy); a new document asks for editing explicitly.
      if (enterEditing) settings.editing = true;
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
    if (!flushPendingVisualEdit()) return;
    await tick();
    dialogs.shutdownError = undefined;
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
    getIncrementalCommit: () => ({ mapId: incrementalCommitMapId, sourceRange: incrementalCommitSourceRange }),
    renderSource,
    cacheSnapshot: cacheRenderedSnapshot,
    setIncrementalCommit: (mapId, sourceRange) => {
      incrementalCommitMapId = mapId;
      incrementalCommitSourceRange = sourceRange;
    },
    scheduleFilesystemLintRefresh,
    scheduleRecoverySnapshot,
    setStatusMessage: (message) => {
      status.message = message;
      if (message.startsWith('Preview refresh failed')) previewError = message;
    },
  });

  async function retryPreview() {
    if (!active || !flushPendingVisualEdit()) return;
    const id = active.id;
    previewError = undefined;
    await renderController.rerender(id, active.source, markdownProfile);
    if (store.activeId === id) visualResetToken += 1;
  }

  function consumeIncrementalCommit(mapId: string): void {
    // A newer visual edit may already have queued another token by the time
    // an older enhancement finishes. Clear only the token that this DOM
    // commit actually consumed so the newer edit cannot lose its mapping.
    if (incrementalCommitMapId !== mapId) return;
    incrementalCommitMapId = undefined;
    incrementalCommitSourceRange = undefined;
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
      && !active.draft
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
      && (visualEditorFor(target) || target?.closest('.cm-editor') || (!textEditingTarget && (editing || mode !== 'source'))));
  }

  function runHistoryShortcut(event: KeyboardEvent, direction: 'undo' | 'redo') {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const visualEditor = visualEditorFor(target);
    if (visualEditorIsComposing(visualEditor)) {
      status.message = `Finish the current text composition before ${direction === 'undo' ? 'undoing' : 'redoing'}`;
      return;
    }
    const pendingVisualEdit = Boolean(visualEditor && flushFocusedVisualEdit(target));
    const applyHistoryAction = () => {
      completeVisualDraft();
      if (direction === 'redo') redoVisualChange();
      else undoVisualChange();
    };
    if (pendingVisualEdit) requestAnimationFrame(applyHistoryAction);
    else applyHistoryAction();
  }

  const commands: AppCommand[] = [
    { id: 'new-document', title: 'New Document', menu: true, palette: true, shortcut: 'Mod+N', run: () => newDocument() },
    { id: 'open-file', title: 'Open File', menu: true, palette: true, shortcut: 'Mod+O', run: () => openFile() },
    { id: 'open-recent', title: 'Open Recent', menu: true, palette: true, run: () => openRecentDialog() },
    { id: 'open-folder', title: 'Open Folder', menu: true, palette: true, run: () => openFolder() },
    { id: 'quick-open', title: 'Quick Open', menu: true, palette: true, shortcut: 'Mod+P', run: () => { quickOpenOpen = true; } },
    { id: 'show-files', title: 'Show Files', palette: true, run: () => revealFiles() },
    { id: 'pin-document', title: 'Pin or Unpin Current Document', palette: true, when: () => Boolean(active?.meta.path), run: () => void togglePinCurrentDocument() },
    { id: 'toggle-editing', title: 'Edit or Read', palette: true, shortcut: 'Mod+E', when: () => Boolean(active), run: () => toggleEditing() },
    { id: 'toggle-left', title: 'Toggle Left Sidebar', menu: true, palette: true, run: () => { setLeftCollapsed(!leftCollapsed); } },
    { id: 'toggle-right', title: 'Toggle Right Sidebar', menu: true, palette: true, run: () => { setRightCollapsed(!rightCollapsed); } },
    { id: 'mode-rendered', title: 'Rendered View', menu: true, palette: true, run: () => { setViewMode('rendered'); } },
    { id: 'mode-source', title: 'Raw View', menu: true, palette: true, run: () => { setViewMode('source'); } },
    { id: 'mode-split', title: 'Split View', menu: true, palette: true, run: () => { setViewMode('split'); } },
    { id: 'focus-reader', title: 'Focus Reader', palette: true, shortcut: 'F11', run: () => toggleReaderFullscreen() },
    { id: 'save', title: 'Save Document', menu: true, palette: true, shortcut: 'Mod+S', run: () => saveActive() },
    { id: 'save-as', title: 'Save As…', menu: true, palette: true, shortcut: 'Mod+Shift+S', run: () => saveActiveAs() },
    { id: 'reload', title: 'Reload from Disk', menu: true, palette: true, run: () => requestReloadActive() },
    { id: 'find', title: 'Find in Document', palette: true, shortcut: 'Mod+F', run: () => openFind() },
    { id: 'collapse-sections', title: 'Collapse All Sections', palette: true, when: () => reader.canFold && !editing, run: () => reader.collapseAll() },
    { id: 'expand-sections', title: 'Expand All Sections', palette: true, when: () => reader.canFold && !editing, run: () => reader.expandAll() },
    { id: 'reader-shortcuts', title: 'Keyboard Shortcuts', palette: true, run: () => { reader.shortcutsOpen = true; } },
    { id: 'check-links', title: 'Check Links', menu: true, palette: true, run: () => revealIssues('all') },
    { id: 'settings', title: 'Settings', menu: true, palette: true, run: () => { dialogs.settings = true; } },
    { id: 'check-for-updates', title: 'Check for updates', menu: true, palette: true, run: () => updater.check({ manual: true }) },
    { id: 'import-html', title: 'Import HTML', palette: true, run: () => importDocument('html') },
    { id: 'import-docx', title: 'Import DOCX', palette: true, run: () => importDocument('docx') },
    { id: 'insert-mermaid', title: 'Insert Mermaid Diagram', palette: true, run: () => insertBlock('mermaid') },
    { id: 'insert-graphviz', title: 'Insert Graphviz Diagram', palette: true, run: () => insertBlock('dot') },
    { id: 'insert-math', title: 'Insert Math Block', palette: true, run: () => insertBlock('math') },
    // Menu and keyboard only.
    { id: 'command-palette', title: 'Command Palette', menu: true, shortcut: ['Mod+K', 'Mod+Shift+P'], run: () => openPalette() },
    { id: 'back', title: 'Back', menu: true, shortcut: 'Alt+ArrowLeft', run: () => goBack() },
    { id: 'forward', title: 'Forward', menu: true, shortcut: 'Alt+ArrowRight', run: () => goForward() },
    { id: 'go-heading', title: 'Go to Heading', menu: true, run: () => revealInspect('outline') },
    { id: 'reindex', title: 'Rescan Workspace', menu: true, run: () => { if (workspace) void changeScanDepth(scanDepth); } },
    { id: 'about', title: 'About Markdown Desktop', menu: true, run: () => { dialogs.about = true; } },
    { id: 'print', title: 'Print', menu: true, run: () => window.print() },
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
    { id: 'toggle-source-drawer', title: 'Toggle Source Drawer', shortcut: 'Mod+Alt+S', run: () => toggleSourceDrawer() },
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
  const platformOpenShortcut = registry.shortcutLabel('open-file', isMac);
  const platformQuickOpenShortcut = registry.shortcutLabel('quick-open', isMac);
  const platformEditShortcut = registry.shortcutLabel('toggle-editing', isMac);
  const platformPaletteShortcut = registry.shortcutLabel('command-palette', isMac, 0);
  const platformCommandsShortcut = registry.shortcutLabel('command-palette', isMac, 1);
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
              status.message = event.ok ? 'Workspace index ready' : 'Workspace index unavailable; live search remains available';
            }
          }),
          registerAppEvent<string>('open-with-failed', (message) => { status.message = openWithFailureMessage(message); }),
          registerAppEvent<string>('document-changed', (documentId) => {
            void handleExternalChange(documentId);
          }),
          registerAppEvent<WorkspaceInfo>('workspace-refreshed', (info) => {
            if (workspace?.id === info.id) workspace = { ...info, indexing: workspace.indexing };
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
      onNativeUnavailable: () => { status.message = 'Native bridge unavailable'; },
      scheduleUpdateCheck: () => updater.scheduleAutomaticCheck(),
    }).finally(finishStartup);
    return () => {
      disposed = true;
      opener.cancelPending();
      updater.dispose();
      loading.dispose();
      metrics.dispose();
      status.dispose();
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
      flushPendingVisualEdit,
      commitVisualDraft: completeVisualDraft,
      undoVisualChange,
      redoVisualChange,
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
      applyVisualDraftEdit,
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
      } catch (error) {
        status.message = String(error);
      }
    }
  }

  async function openFile() {
    if (!isTauri) {
      status.message = 'File dialogs are available in the desktop build';
      return;
    }
    // A refused pick (a non-Markdown file on a phone) rejects with the reason; say so instead of
    // leaving an unhandled rejection and a picker that closes with no explanation.
    let selected: Awaited<ReturnType<typeof pickMarkdownPath>>;
    try {
      selected = await pickMarkdownPath();
    } catch (error) {
      status.message = invokeErrorMessage(error);
      return;
    }
    if (selected) await openDocumentPath(selected.token);
  }

  async function newDocument() {
    if (!isTauri) {
      status.message = 'New documents are available in the desktop build';
      return;
    }
    await opener.open({
      loadingTitle: 'Creating document…',
      load: () => createUntitledDocument(markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not create document',
      status: { during: 'Creating document…', after: 'Untitled document' },
      enterEditing: true,
      track: false,
    });
  }

  async function openFolder() {
    if (!isTauri) {
      status.message = 'Folder dialogs are available in the desktop build';
      return;
    }
    const selected = await pickWorkspacePath();
    if (selected) await openWorkspacePath(selected.token);
  }

  async function openDocumentPath(token: string, existingLoadingGeneration?: number) {
    if (!isTauri) return;
    await opener.open({
      loadingTitle: 'Opening document…',
      loadingGeneration: existingLoadingGeneration,
      load: () => openDocumentGrant(token, markdownProfile, compatibilityTarget),
      errorPrefix: 'Could not open document',
      status: { during: 'Opening document…', after: 'Rendered from the current source' },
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
    status.message = 'Recent file history cleared';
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
      status.message = 'Recent files are available in the desktop build';
      return;
    }
    if (!recentDocuments.includes(path) && !library.isPinned(path)) return;
    if (!flushPendingVisualEdit()) return;
    openingRecentPath = path;
    const loadingGeneration = loading.begin('Opening recent document…');
    try {
      const grant = await issueRecentDocumentGrant(path);
      if (!grant) {
        removeRecentDocument(path);
        status.message = 'That recent Markdown file is no longer available';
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
    if (!flushPendingVisualEdit()) return;
    const operation = ++workspaceOperationGeneration;
    const requestedDepth = scanDepth;
    searchGeneration += 1;
    searchResults = [];
    status.message = `Scanning workspace to depth ${requestedDepth}…`;
    workspaceLoading = true;
    treeScanning = true;
    try {
      const nextWorkspace = await openWorkspaceGrant(token, requestedDepth);
      if (operation !== workspaceOperationGeneration) return;
      adoptWorkspace(nextWorkspace);
    } catch (error) {
      if (operation === workspaceOperationGeneration) status.message = `Could not open workspace: ${invokeErrorMessage(error)}`;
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
    if (!isTauri || workspace || active) return false;
    const grant = await resumeLastDocumentGrant();
    if (!grant || grant.kind !== 'document' || workspace || active) return false;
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
    const warningCount = nextWorkspace.warnings.length;
    const warningNote = warningCount
      ? `; ${warningCount} folder${warningCount === 1 ? '' : 's'} skipped`
      : '';
    status.message = nextWorkspace.indexedFiles
      ? `${nextWorkspace.indexedFiles} Markdown files at depth ${nextWorkspace.scanDepth}${warningNote}`
      : `No Markdown files at depth ${nextWorkspace.scanDepth}${warningNote}`;
  }

  async function changeScanDepth(next: number) {
    const requestedDepth = settings.setScanDepth(next);
    const requestedWorkspace = workspace;
    if (!requestedWorkspace || !isTauri) return;
    const operation = ++workspaceOperationGeneration;
    searchGeneration += 1;
    searchResults = [];
    treeScanning = true;
    status.message = `Rescanning to depth ${requestedDepth}…`;
    try {
      const nextWorkspace = await refreshWorkspace(requestedWorkspace.id, requestedDepth);
      if (operation !== workspaceOperationGeneration || workspace?.id !== requestedWorkspace.id) return;
      workspace = nextWorkspace;
      // A rescan is also the documented way to retry failed backlinks.
      backlinksVersion += 1;
      applyWorkspaceScanStatus(nextWorkspace);
    } catch (error) {
      if (operation === workspaceOperationGeneration) status.message = `Could not rescan workspace: ${invokeErrorMessage(error)}`;
    } finally {
      if (operation === workspaceOperationGeneration) treeScanning = false;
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
    if (!phoneShell) void setWindowTitle(windowTitleFor(active?.title, active?.dirty ?? false));
  });
  const activeSubtitle = $derived.by(() => {
    if (!active) return workspace?.name ?? '';
    const place = workspace ? workspace.name : recentDocumentSummary(active.meta.path).detail;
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
  const anyOverlayOpen = $derived(phoneShell && (!leftCollapsed || !rightCollapsed || dialogs.stack.depth > 0 || dialogs.palette));
  // System Back peels one layer per press on a phone: the topmost overlay, then edit mode
  // (back to the reader), then the app itself.
  const backLayerOpen = $derived(anyOverlayOpen || (phoneShell && Boolean(active) && (editing || readerFullscreen)));
  const backGuard = typeof window === 'undefined' ? undefined : new BackGuard(
    windowBackGuardHost(),
    () => {
      // The command palette is not a stack dialog: it sits above everything, so Back closes it first.
      if (dialogs.palette) { closePalette(); return; }
      if (dialogs.stack.closeTop()) return;
      if (layout.sidebarsAreDrawers && (!leftCollapsed || !rightCollapsed)) closeDrawers();
      else if (readerFullscreen) exitReaderFullscreen();
      else finishEditing();
    },
    () => untrack(() => backLayerOpen),
  );
  $effect(() => { backGuard?.sync(backLayerOpen); });
  $effect(() => () => backGuard?.dispose());
  function openAppMenu() {
    documentSwitcherOpen = false;
    appMenuOpen = true;
  }
  /** The app bar's one-tap view toggle: Rendered -> Raw, anything else -> Rendered. Split is chosen from the app menu. */
  function toggleRawView() {
    if (!active || editing) return;
    setViewMode(effectiveViewMode === 'rendered' ? 'source' : 'rendered');
  }
  const appMenuActions: AppMenuActions = {
    save: () => void saveActive(),
    find: () => openFind(),
    copySource: () => void copyRendered(),
    exportHtml: () => void exportHtml(),
    exportCopy: () => void saveActiveAs(),
    toggleReader: toggleReaderFullscreen,
    revealCompatibility: () => revealIssues('compatibility'),
    toggleSource: toggleSourceDrawer,
    refreshPreview: () => void retryPreview(),
    setView: (next) => { setViewMode(next); },
    toggleSplitLink: () => splitLink.toggle(),
    installUpdate: () => updater.promptInstall(),
    back: goBack,
    forward: goForward,
    showDocuments: () => { documentSwitcherOpen = true; },
    showFiles: revealFiles,
    showOutline: () => { outlineSheetOpen = true; },
    showInspect: () => revealInspect('links'),
    quickOpen: () => { quickOpenOpen = true; },
    openFile: () => void openFile(),
    showRecent: () => void openRecentDialog(),
    openSettings: () => { dialogs.settings = true; },
  };
  const appMenuState = $derived<AppMenuState>({
    hasDocument: Boolean(active),
    dirty: active?.dirty ?? false,
    editing,
    readerFocus: readerFullscreen,
    sourceVisible: sourceViewVisible,
    viewMode: effectiveViewMode,
    splitAllowed: layout.splitAllowed,
    splitLink: splitLink.enabled,
    updateLabel: updater.checkState === 'available' && updater.pending ? `Update ${formatVersionLabel(updater.pending.version)}` : '',
    canGoBack: store.canGoBack,
    canGoForward: store.canGoForward,
    documentCount: store.tabs.length,
    headingCount: active?.headings.length ?? 0,
    compatibilityLabel: compatibilitySummary.label,
    lines: metrics.value?.lines ?? 1,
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
      const pendingVisualEdit = hasPendingVisualEdit(documentId);
      if (tab.dirty || pendingVisualEdit) {
        dialogs.conflict = {
          tabId: tab.id,
          diskSource: inspection.diskSource,
          currentRevision: inspection.currentRevision,
          diskMeta: inspection.diskMeta,
        };
        status.message = 'File changed on disk — your unsaved edits are protected';
      } else {
        // reloadTab resolves the same tab by ID and therefore cannot reload
        // another document if the active tab changed during the inspection.
        await reloadTab(tab.id, generation);
      }
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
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
      incrementalCommitMapId = undefined;
      incrementalCommitSourceRange = undefined;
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
      draft?: VisualDraftState | null;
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
    if (resolution?.fallback && from !== to) status.message = 'Selected containing Markdown block';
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
    shell.sourceActive = false;
    if (resolvedSelection) {
      shell.editor = resolvedSelection;
    }
  }

  function handleSlashCommand(mapId: string, command: SlashCommand, requestedSelection?: TextSelection) {
    if (!active) return;
    if (!slashCommandAvailable(command, markdownProfile)) {
      status.message = `/${command.replaceAll('-', ' ')} is unavailable in the ${markdownProfile} profile`;
      return;
    }
    if (!sourceMapIsCurrentFor(active)) {
      status.message = 'Preview is still refreshing; wait before inserting a slash command';
      return;
    }
    const selection = requestedSelection
      && isValidSourceRange(active.source, requestedSelection.from, requestedSelection.to)
      ? requestedSelection
      : mapId === EMPTY_VISUAL_MAP_ID
        ? { from: active.source.length, to: active.source.length }
        : mappedSelectionFor(active, mapId);
    if (!selection) {
      status.message = 'This visual block is stale; refresh it before inserting';
      return;
    }
    shell.selectedMapId = mapId;
    shell.selectedVisual = selection;
    shell.editor = selection;
    const dialogKind = slashCommandInsertKind(command);
    if (dialogKind) {
      requestInsertDialog(dialogKind);
      return;
    }
    const result = insertSlashCommand(active.source, selection, command);
    if (!result) return;
    recordSourceChange(active.id, active.source, result.source, selection, result.selection);
    shell.editor = result.selection;
    shell.selectedVisual = result.selection;
    void updateSource(result.source, true);
    status.message = `Inserted ${command.replaceAll('-', ' ')}`;
  }

  function requestInsertDialog(kind: InsertKind) {
    insertDialogToken += 1;
    insertDialogRequest = { kind, token: insertDialogToken };
  }

  function handleSourceSlashCommand(command: SlashCommand, selection: TextSelection) {
    if (!active || selection.from < 0 || selection.to < selection.from || selection.to > active.source.length) return;
    if (!slashCommandAvailable(command, markdownProfile)) {
      status.message = `/${command.replaceAll('-', ' ')} is unavailable in the ${markdownProfile} profile`;
      return;
    }
    const typedCommand = active.source.slice(selection.from, selection.to);
    if (!/^\/[a-z-]*$/i.test(typedCommand)) return;

    const dialogKind = slashCommandInsertKind(command);
    if (dialogKind) {
      const cleared = applyVisualDraftPatch(active.source, selection, typedCommand, '');
      if (!cleared) {
        status.message = 'The source changed before the slash command could be applied';
        return;
      }
      recordSourceChange(active.id, active.source, cleared.source, selection, cleared.selection);
      shell.editor = cleared.selection;
      shell.selectedVisual = undefined;
      void updateSource(cleared.source, true);
      requestInsertDialog(dialogKind);
      status.message = 'Choose the details for this Markdown insert';
      return;
    }

    const result = insertSlashCommand(active.source, selection, command);
    if (!result) return;
    recordSourceChange(active.id, active.source, result.source, selection, result.selection);
    shell.editor = result.selection;
    shell.selectedVisual = undefined;
    void updateSource(result.source, true);
    status.message = `Inserted ${command.replaceAll('-', ' ')}`;
  }

  function revealMapInSource(mapId: string) {
    if (!active) return;
    const selection = mappedSelectionFor(active, mapId);
    if (!selection) {
      status.message = 'This source mapping is stale; refresh the preview before editing';
      return;
    }
    if (!setViewMode('split')) return;
    shell.selectedMapId = mapId;
    shell.editor = selection;
    shell.selectedVisual = selection;
    status.message = 'Selected the block in the Markdown source editor';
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
        status.message = 'Selected the exact issue range in the Markdown source editor';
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
      status.message = 'Enable editing before applying a Markdown fix';
      return;
    }
    const result = applyIssueFix(active.source, issue, active.sourceMap.sourceHash);
    if (!result) {
      status.message = 'This diagnostic is stale; wait for the preview to refresh and try again';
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
    settings.setEditingPreference(true);
    if (mode === 'source') setViewMode('split');
    else if (sourceVisible) view.apply({ sourceEditorMounted: true });
    status.message = 'Visual editing enabled';
  }

  /** Finish visual editing after flushing any focused contentEditable block. */
  function finishEditing() {
    if (!editing) return;
    if (!flushPendingVisualEdit()) return;
    settings.setEditingPreference(false);
    setViewMode('rendered');
    shell.clearMapped();
    status.message = 'Reading view restored';
  }

  function setViewMode(next: ViewMode): boolean {
    // A view switch can remove the rendered pane and therefore destroy a
    // contentEditable block. Commit its source-range patch before changing
    // the view, while allowing no-op clicks to leave the active caret alone.
    if (!layout.splitAllowed && next === 'split') next = 'source';
    if (next !== mode && !flushPendingVisualEdit()) return false;
    // Phones switch between whole-screen Rendered and Raw views: keep the reader's place (as a source
    // offset) instead of restarting at the top of the other view.
    const carry = phoneShell && active && ((mode === 'rendered' && next === 'source') || (mode === 'source' && next === 'rendered'))
      ? { from: mode, offset: mode === 'rendered' ? renderedTopSourceOffset(sourceSpanLookup) : rawTopSourceOffset() }
      : null;
    view.setMode(next);
    if (carry?.offset !== null && carry?.offset !== undefined) {
      if (carry.from === 'rendered') revealRawSourceOffset(carry.offset);
      else revealRenderedSourceOffset(sourceSpanLookup, carry.offset);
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

  function toggleSourceDrawer() {
    if (!active) return;
    if (mode !== 'rendered') {
      if (!setViewMode('rendered')) return;
      void tick().then(() => focusElementById('toggle-source-drawer', PHONE_MENU_TRIGGER));
      return;
    }
    const wasVisible = sourceVisible;
    view.apply({ sourceEditorMounted: true, sourceVisible: !wasVisible });
    if (wasVisible) void tick().then(() => focusElementById('toggle-source-drawer', PHONE_MENU_TRIGGER));
  }

  function enterReaderFullscreen() {
    if (!active || readerFullscreen) return;
    if (!flushPendingVisualEdit()) return;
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

  /**
   * Apply the current visual keystroke as a guarded source-range patch. The
   * rendered DOM intentionally remains mounted until the edit leaves the
   * block, while CodeMirror receives the authoritative source immediately.
   */
  function applyVisualDraftEdit(
    mapId: string,
    selection: TextSelection,
    expectedMarkdown: string,
    replacementMarkdown: string,
  ): TextSelection | null {
    if (!active) return null;
    const applied = applyVisualDraftPatch(active.source, selection, expectedMarkdown, replacementMarkdown);
    if (!applied) {
      status.message = 'The visual edit became stale; refresh the rendered preview before continuing';
      return null;
    }
    shell.editor = applied.selection;
    if (mapId !== EMPTY_VISUAL_MAP_ID) {
      shell.selectedMapId = mapId;
      shell.selectedVisual = applied.selection;
    }
    const historyAnchor = active.draft
      ? undefined
      : { source: active.source, selection };
    updateSource(applied.source, true, active.id, {
      render: 'none',
      preserveRenderedMap: true,
      draft: nextDraftState(mapId, selection, replacementMarkdown, active.draft, historyAnchor),
    });
    status.message = 'Editing Markdown…';
    return applied.selection;
  }

  /** Start one render after a visual draft leaves its contenteditable block. */
  function completeVisualDraft() {
    // A compositionend/input event can call this callback in the same turn as
    // applyVisualDraftEdit(). Read the authoritative tab collection instead
    // of the derived `active` value so a just-applied draft is never lost to a
    // stale derived snapshot. This is especially important for large
    // documents, where the following render is intentionally asynchronous.
    const tab = store.activeId ? store.tabs.find((item) => item.id === store.activeId) : undefined;
    if (!tab?.draft) return;
    const historyCommit = visualDraftHistoryCommit(tab.draft, tab.source, shell.editor);
    if (historyCommit) {
      recordSourceChange(
        tab.id,
        historyCommit.before,
        historyCommit.after,
        historyCommit.beforeSelection,
        historyCommit.afterSelection,
        historyCommit.group,
      );
    }
    incrementalCommitMapId = tab.draft?.mapId ?? undefined;
    incrementalCommitSourceRange = tab.draft?.currentRange;
    updateSource(tab.source, true, tab.id, {
      render: 'immediate',
      skipFilesystemLint: true,
    });
  }

  function commitVisualBlock(mapId: string, text: string, replacementMarkdown?: string): boolean {
    if (!active) return false;
    if (mapId === EMPTY_VISUAL_MAP_ID) {
      const replacement = replacementMarkdown ?? markdownForSimpleVisualBlock('paragraph', '', text);
      const applied = applyVisualDraftPatch(active.source, { from: 0, to: 0 }, '', replacement);
      if (!applied) {
        status.message = 'The empty document became stale; no visual edit was applied';
        return false;
      }
      recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
      shell.editor = applied.selection;
      shell.selectedVisual = undefined;
      void updateSource(applied.source, true);
      shell.selectedVisual = applied.selection;
      status.message = 'Started the Markdown document without reserializing it';
      return true;
    }
    const span = mappedSpanForId(active.sourceMap, mapId);
    if (span?.kind === 'table_cell') {
      const selection = mappedSelectionFor(active, mapId);
      if (!selection) {
        status.message = 'This table cell became stale; no visual edit was applied';
        return false;
      }
      const replacement = editGfmTableCell(active.source, selection, text);
      if (!replacement) {
        status.message = 'This cell contains Markdown syntax and remains source-editable';
        return false;
      }
      recordSourceChange(active.id, active.source, replacement.source, shell.editor, replacement.selection);
      shell.editor = replacement.selection;
      void updateSource(replacement.source, true);
      shell.selectedVisual = replacement.selection;
      status.message = 'Updated the table cell without reserializing the table';
      return true;
    }
    if (span?.kind === 'code_block') {
      if (span.attrs.fenced !== true || !replacementMarkdown) {
        status.message = 'This code block remains source-editable because its fence is not safe to edit visually';
        return false;
      }
      const selection = mappedSelectionFor(active, mapId);
      if (!selection) {
        status.message = 'This code block became stale; no visual edit was applied';
        return false;
      }
      const hash = currentPatchHash(active);
      if (!hash) {
        status.message = 'The code edit became stale; refresh the rendered preview before continuing';
        return false;
      }
      const applied = applyMappedSourcePatch(active.source, hash, active.sourceMap, mapId, replacementMarkdown);
      if (!applied) {
        status.message = 'The code edit became stale; no source was changed';
        return false;
      }
      recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
      shell.editor = applied.selection;
      void updateSource(applied.source, true);
      shell.selectedVisual = applied.selection;
      status.message = 'Updated the code block without rewriting the surrounding Markdown';
      return true;
    }
    if (!span || !['heading', 'paragraph', 'list_item', 'task_item'].includes(span.kind)) return false;
    const selection = mappedSelectionFor(active, mapId);
    if (!selection) {
      status.message = 'This visual block is stale; refresh it before editing';
      return false;
    }
     const replacement = replacementMarkdown ?? markdownForSimpleVisualBlock(
       span.kind as SimpleVisualBlockKind,
      active.source.slice(selection.from, selection.to),
      text,
      Number(span.attrs.level),
    );
    const hash = currentPatchHash(active);
    if (!hash) {
      status.message = 'The visual edit became stale; refresh the rendered preview before continuing';
      return false;
    }
    const applied = applyMappedSourcePatch(active.source, hash, active.sourceMap, mapId, replacement);
    if (!applied) {
      status.message = 'The visual edit became stale; no source was changed';
      return false;
    }
    recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
    shell.editor = applied.selection;
    void updateSource(applied.source, true);
    shell.selectedVisual = applied.selection;
    status.message = 'Updated the visual block without reserializing the document';
    return true;
  }

  function commitVisualStructureEdit(patch: VisualStructurePatch): boolean {
    if (!active) return false;
    const before = active.source;
    const expected = before.slice(patch.from, patch.to);
    const applied = applyVisualDraftPatch(
      before,
      { from: patch.from, to: patch.to },
      expected,
      patch.replacement,
    );
    if (!applied || !isValidSourceRange(applied.source, patch.selection.from, patch.selection.to)) {
      status.message = 'The visual structure edit became stale; no source was changed';
      return false;
    }
    recordSourceChange(active.id, before, applied.source, shell.editor, patch.selection);
    shell.editor = patch.selection;
    shell.selectedVisual = patch.selection;
    void updateSource(applied.source, true);
    status.message = 'Updated Markdown structure without rewriting the document';
    return true;
  }

  function handleVisualFormat(mapId: string, selection: TextSelection, action: FormatAction): boolean {
    if (!active) return false;
    if (action === 'underline' && markdownProfile === 'commonmarkStrict') {
      status.message = 'Underline is unavailable in the CommonMark Strict profile';
      return false;
    }
    shell.selectedMapId = mapId;
    shell.selectedVisual = selection;
    shell.editor = selection;
    if (action === 'link') {
      requestInsertDialog('link');
      return true;
    }
    void applySourceEdit((current) => {
      const result = applyFormatting(current, selection, action);
      return result;
    }, true);
    return true;
  }

  function commitDetailsSummary(mapId: string, text: string): boolean {
    if (!active) return false;
    const selection = mappedSelectionFor(active, mapId);
    if (!selection) {
      status.message = 'This details block is stale; refresh it before editing';
      return false;
    }
    const patch = detailsSummaryPatch(active.source, selection, text);
    if (!patch) {
      status.message = 'This summary contains markup and remains source-editable';
      return false;
    }
    const applied = applyVisualDraftPatch(
      active.source,
      { from: patch.from, to: patch.to },
      active.source.slice(patch.from, patch.to),
      patch.replacement,
    );
    if (!applied) {
      status.message = 'The details edit became stale; no source was changed';
      return false;
    }
    recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
    shell.editor = applied.selection;
    shell.selectedMapId = mapId;
    shell.selectedVisual = applied.selection;
    void updateSource(applied.source, true);
    status.message = 'Updated the details summary without rewriting its body';
    return true;
  }

  function moveBlock(movingMapId: string, targetMapId: string, position: BlockMovePosition): boolean {
    if (!active) return false;
    if (!sourceMapIsCurrentFor(active)) {
      status.message = 'Preview is still refreshing; wait before moving this block';
      return false;
    }
    const before = active.source;
    const result = moveMappedBlock(before, active.sourceMap, movingMapId, targetMapId, position, activeSourceSelectionIndex);
    if (!result) {
      status.message = 'This block cannot move across unmapped Markdown content';
      return false;
    }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    shell.editor = result.selection;
    shell.selectedMapId = movingMapId;
    shell.selectedVisual = result.selection;
    void updateSource(result.source, true);
    status.message = `Moved block ${position} the target without rewriting other content`;
    return true;
  }

  function deleteBlock(mapId: string): boolean {
    if (!active) return false;
    if (!sourceMapIsCurrentFor(active)) {
      status.message = 'Preview is still refreshing; wait before deleting this block';
      return false;
    }
    const before = active.source;
    const result = deleteMappedBlock(before, active.sourceMap, mapId, activeSourceSelectionIndex);
    if (!result) {
      status.message = 'This block cannot be deleted across unmapped Markdown content';
      return false;
    }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    shell.editor = result.selection;
    shell.selectedMapId = undefined;
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    void updateSource(result.source, true);
    status.message = 'Deleted the Markdown block; undo is available';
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

  function undoVisualChange() {
    if (!active) return;
    if (!flushPendingVisualEdit()) return;
    const history = sourceHistory.get(active.id) ?? [];
    const entry = history.at(-1);
    if (!entry || entry.after !== active.source) {
      status.message = 'No visual edit is available to undo';
      return;
    }
    history.pop();
    sourceHistory.set(active.id, history);
    const redo = sourceRedoHistory.get(active.id) ?? [];
    redo.push(entry);
    sourceRedoHistory.set(active.id, redo);
    shell.editor = entry.beforeSelection;
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    const restored = restoreRenderedSnapshot(active.id, renderedSnapshotFor(active.id, entry.before));
    updateSource(entry.before, true, active.id, { render: restored ? 'none' : 'debounced', preserveRenderedMap: restored });
    status.message = 'Undid the last Markdown edit';
  }

  function redoVisualChange() {
    if (!active) return;
    if (!flushPendingVisualEdit()) return;
    const redo = sourceRedoHistory.get(active.id) ?? [];
    const entry = redo.at(-1);
    if (!entry || entry.before !== active.source) {
      status.message = 'No visual edit is available to redo';
      return;
    }
    redo.pop();
    sourceRedoHistory.set(active.id, redo);
    const history = sourceHistory.get(active.id) ?? [];
    history.push(entry);
    sourceHistory.set(active.id, history);
    shell.editor = entry.afterSelection;
    shell.selectedVisual = undefined;
    shell.sourceActive = true;
    const restored = restoreRenderedSnapshot(active.id, renderedSnapshotFor(active.id, entry.after));
    updateSource(entry.after, true, active.id, { render: restored ? 'none' : 'debounced', preserveRenderedMap: restored });
    status.message = 'Redid the last Markdown edit';
  }

  /** Commit a focused visual block before a keyboard or toolbar action reads source. */
  function flushFocusedVisualEdit(focusTarget?: HTMLElement | null): boolean {
    const focused = focusTarget ?? document.activeElement;
    if (!(focused instanceof HTMLElement)) return false;
    const editor = visualEditorFor(focused);
    if (!editor || !renderedPaneElement()?.contains(editor)) return false;
    if (visualEditorIsComposing(editor)) {
      status.message = 'Finish the current text composition before leaving visual editing';
      return false;
    }
    editor.blur();
    return true;
  }

  /**
   * Commit any visual block that would otherwise be destroyed by navigation.
   * Normally a pointer action blurs the block first, but tab switches,
   * workspace navigation, and native dialogs can race that browser event.
   * Never force a blur through an active IME composition: the user must finish
   * the composition so its text remains source-authoritative.
   */
  function flushPendingVisualEdit(): boolean {
    const pending = pendingVisualEditor();
    if (!pending) return true;
    if (visualEditorIsComposing(pending)) {
      status.message = 'Finish the current text composition before navigating';
      return false;
    }
    blurVisualEditor(pending);
    return true;
  }

  function nextRenderGeneration(tabId: string) {
    return renderController.nextGeneration(tabId);
  }

  function openFind() {
    if (!active) return;
    if (!flushPendingVisualEdit()) return;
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
      status.message = 'The source editor became stale; refresh it before continuing';
      return;
    }
    if (nextSource === active.source) return;
    const tab = active;
    recordSourceChange(tab.id, tab.source, nextSource, shell.editor, shell.editor, 'source-typing');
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
      status.message = 'The Find results are stale; refresh the document before replacing';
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
        status.message = 'The source changed before the pasted image could be linked';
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
      replaceSelectionInTab(
        pasteTabId,
        pasteSource,
        pasteSelection,
        await htmlToMarkdown(html, markdownLineEnding(pasteSource), event.clipboardData.getData('text/plain')),
      );
      status.message = 'Rich clipboard content converted to clean Markdown';
    } else if (event.clipboardData.types.includes('text/plain')) {
      event.preventDefault();
      replaceSelectionInTab(
        pasteTabId,
        pasteSource,
        pasteSelection,
        plainTextPaste(event.clipboardData.getData('text/plain')),
      );
    }
  }

  async function handleVisualPaste(
    mapId: string,
    selection: TextSelection | null,
    html: string,
    plainText: string,
  ) {
    const pasteTab = active;
    if (!pasteTab) return;
    const pasteTabId = pasteTab.id;
    const pasteSource = pasteTab.source;
    const pasteSelection = mapId === EMPTY_VISUAL_MAP_ID ? { from: 0, to: 0 } : selection;
    if (!pasteSelection) {
      status.message = 'This visual position cannot be mapped safely; use the source drawer for this paste';
      return;
    }

    const converted = await htmlToMarkdown(html, markdownLineEnding(pasteSource), plainText);
    const insert = converted.trim() || plainTextPaste(plainText).trim();
    if (!insert) {
      status.message = 'The clipboard did not contain transferable Markdown content';
      return;
    }
    if (replaceSelectionInTab(pasteTabId, pasteSource, pasteSelection, insert)) {
      status.message = 'Rich clipboard content converted to clean Markdown';
    }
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
        status.message = `${info.name} is already inside the asset folder; choose link or copy`;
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
      status.message = 'Asset consolidation is available in the desktop build';
      return;
    }
    if (consolidatingAssets) return;
    const tabId = active.id;
    const baseSource = active.source;
    const consolidationAssetFolder = assetFolder;
    const consolidationSelection = { ...shell.editor };
    consolidatingAssets = true;
    status.message = 'Checking local image references…';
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
      status.message = `Could not consolidate images: ${invokeErrorMessage(error)}`;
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
      status.message = 'The document changed before the edit could be linked';
      return false;
    }
    const before = tab.source;
    const applied = applyVisualDraftPatch(
      before,
      selection,
      before.slice(selection.from, selection.to),
      insert,
    );
    if (!applied) {
      status.message = 'The current source selection is stale or unsafe; refresh before inserting';
      return false;
    }
    recordSourceChange(tabId, before, applied.source, selection, applied.selection);
    if (store.activeId === tabId) shell.editor = applied.selection;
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

  async function importDocument(kind: 'html' | 'docx') {
    const importTab = active;
    if (!isTauri || !importTab) {
      status.message = 'Open a Markdown document before importing content';
      return;
    }
    const importTabId = importTab.id;
    const importSource = importTab.source;
    const importSelection = { ...shell.editor };
    const selected = await pickImportPath(kind);
    if (!selected) return;
    const bytes = await readImportGrant(selected.token);
    if (kind === 'html') {
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      const applied = replaceSelectionInTab(importTabId, importSource, importSelection, await htmlToMarkdown(text, markdownLineEnding(importTab.source)));
      if (applied) status.message = 'HTML imported as sanitized Markdown';
    } else {
      const mammoth = await import('mammoth');
      const result = await mammoth.convertToHtml({ arrayBuffer: new Uint8Array(bytes).buffer });
      const applied = replaceSelectionInTab(importTabId, importSource, importSelection, await htmlToMarkdown(result.value, markdownLineEnding(importTab.source)));
      if (applied) {
        status.message = result.messages.length ? `DOCX imported with ${result.messages.length} adjustments` : 'DOCX imported as semantic Markdown';
      }
    }
  }

  async function validateReferenceSelection(source: string, selection: TextSelection): Promise<boolean> {
    const reference = parseReferenceOccurrence(source, selection, source[selection.from] === '!');
    if (!reference || !isTauri) return true;
    const byteOffset = (offset: number) => new TextEncoder().encode(source.slice(0, offset)).length;
    return validateReferenceEdit(source, { occurrenceFrom: byteOffset(selection.from), occurrenceTo: byteOffset(selection.to), definitionFrom: byteOffset(reference.definition.from), definitionTo: byteOffset(reference.definition.to), label: reference.definition.label });
  }

  async function applySourceEdit(patch: (source: string) => EditResult, preserveVisualSelection = false) {
    if (!active) return;
    const tabId = active.id;
    const before = active.source;
    const result = patch(before);
    const reference = parseReferenceOccurrence(before, shell.editor, before[shell.editor.from] === '!');
    if (reference && isTauri) {
      try {
        if (!await validateReferenceSelection(before, shell.editor)) {
          status.message = 'The shared reference could not be verified. Edit its definition in Raw view.';
          return;
        }
      } catch (error) { status.message = invokeErrorMessage(error); return; }
      if (active?.id !== tabId || active.source !== before) { status.message = 'Edit cancelled because the document changed during validation'; return; }
    }
    // The returned selection belongs to the edited source, not the pre-edit
    // source. Insertions at the end commonly place the caret beyond the old
    // length; validating against `before` would incorrectly reject them.
    if (!isValidSourceRange(result.source, result.selection.from, result.selection.to)) {
      status.message = 'The edit returned an unsafe source selection and was not applied';
      return;
    }
    recordSourceChange(active.id, before, result.source, shell.editor, result.selection);
    void updateSource(result.source, true);
    shell.editor = result.selection;
    if (preserveVisualSelection) shell.selectedVisual = result.selection;
    status.message = 'Updated Markdown source without reserializing the document';
  }

  function saveActive(): Promise<void> {
    const id = store.activeId;
    if (!id) return Promise.resolve();
    const existing = pendingSaves.get(id);
    if (existing) return existing;
    const pending = performSaveActive(id).finally(() => pendingSaves.delete(id));
    pendingSaves.set(id, pending);
    return pending;
  }

  async function performSaveActive(id: string) {
    if (!flushPendingVisualEdit()) return;
    // contentEditable blur invokes the source-range callback synchronously,
    // but allow Svelte to publish the updated tab before taking the save
    // snapshot. This prevents Ctrl+S from saving stale DOM-only text.
    await tick();
    const tab = store.tabs.find((entry) => entry.id === id);
    if (!tab) return;
    if (!tab.dirty) { status.message = 'No changes to save'; return; }
    if (!isTauri) return;
    if (isUntitledDocumentId(tab.id)) {
      await saveActiveAs(tab.id);
      return;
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
      status.message = 'Saved atomically';
    } catch (error) {
      const parsed = parseInvokeError(error);
      if (parsed.kind === 'Conflict') {
        dialogs.conflict = { tabId, diskSource: parsed.detail.diskSource, currentRevision: parsed.detail.currentRevision, diskMeta: parsed.detail.diskMeta };
        status.message = 'Save paused to prevent a lost update';
      } else {
        status.message = parsed.kind === 'Message' ? parsed.detail : 'Save paused to prevent a lost update';
      }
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
    if (!isTauri) { status.message = 'Save As is available in the desktop build'; return; }
    if (id === store.activeId && !flushPendingVisualEdit()) return;
    const tabId = tab.id;
    try {
      const selected = await pickSavePath(isUntitledDocumentId(tab.id) ? 'Untitled.md' : (tab.meta.fileName || `${tab.title}.md`));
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
        status.message = 'Saved a new Markdown file after the original tab closed';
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
          status.message = 'Saved the earlier snapshot; newer edits remain in the original tab';
          return;
        }
        // The new file is still a valid user-requested snapshot, but the
        // original tab changed while native I/O was in flight. Keep both
        // documents visible instead of clobbering the newer source. The old
        // runtime state and recovery snapshot remain owned by that tab.
        cacheRenderedSnapshot(document.id, document.source, document);
        store.tabs = [...store.tabs, asOpenTab(document)];
        rememberOpenedDocument(document.meta.path);
        status.message = 'Saved a snapshot as a new Markdown file; newer edits remain in the original tab';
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
      status.message = 'Saved as a new Markdown file';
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
      status.message = 'Reloaded the disk version';
      await loading.finishCommit(loadingGeneration);
    } catch (error) {
      status.message = `Could not reload the disk version: ${invokeErrorMessage(error)}`;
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
      const adopted = await adoptDiskRevision(resolution.tabId);
      if (!isCurrentConflict(resolution)
        || (generation !== undefined && externalChangeGenerations.get(resolution.tabId) !== generation)) {
        status.message = 'Conflict resolution cancelled because a newer disk change was detected';
        return;
      }
      store.update(resolution.tabId, (tab) => ({ ...tab, revision: adopted.revision, meta: { ...adopted.meta, profile: markdownProfile } }));
      dialogs.conflict = null;
      status.message = 'Kept your in-memory edits; save again after reviewing the disk change';
    } catch (error) {
      status.message = invokeErrorMessage(error);
    }
  }

  async function reloadFromConflict() {
    const resolution = dialogs.conflict;
    if (!resolution) return;
    await reloadFromDisk(resolution.tabId, {
      loadingTitle: 'Reloading disk version…',
      cancelMessage: 'Reload cancelled because newer edits were made while resolving the conflict',
      stillValid: () => isCurrentConflict(resolution),
      onCommit: () => { dialogs.conflict = null; },
    });
  }

  function requestReloadActive() {
    const tab = active;
    if (!tab) {
      status.message = 'Open a Markdown document before reloading';
      return;
    }
    if (!isTauri) {
      status.message = 'Reload from disk is available in the desktop application';
      return;
    }
    if (isUntitledDocumentId(tab.id)) {
      status.message = 'Untitled documents are not on disk yet; use Save As first';
      return;
    }
    if (!flushPendingVisualEdit()) return;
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
    const tab = store.get(id);
    if (tab?.dirty || hasPendingVisualEdit(id)) {
      dialogs.closeTabId = id;
      return;
    }
    void completeCloseTab(id);
  }

  async function completeCloseTab(id: string) {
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
    if (store.activeId && store.activeId !== id && !flushPendingVisualEdit()) return;
    if (store.activeId !== id) shell.clear();
    store.activate(id);
    showWelcome = false;
  }

  function goBack() {
    if (!store.canGoBack) return;
    if (!flushPendingVisualEdit()) return;
    shell.clear();
    store.goBack();
  }

  function goForward() {
    if (!store.canGoForward) return;
    if (!flushPendingVisualEdit()) return;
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
        if (operation === searchGeneration) status.message = `Workspace search failed: ${invokeErrorMessage(error)}`;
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
        view.setMode('split');
        shell.editor = { from, to: from + (lines[lineIndex]?.[0].replace(/[\r\n]+$/, '').length ?? 0) };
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
      status.message = 'This link is not source-mapped yet';
      return;
    }
    const selection = mappedSelectionFor(active, link.mapId);
    if (!selection) {
      status.message = 'This link mapping is stale; refresh the preview before selecting it';
      return;
    }
    if (!setViewMode('split')) return;
    shell.selectedMapId = link.mapId;
    shell.selectedVisual = selection;
    shell.editor = selection;
    status.message = 'Selected the link in the rendered preview and source editor';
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

  async function exportHtml() {
    if (!active) return;
    const blob = new Blob([`<!doctype html><meta charset="utf-8"><title>${escapeHtml(active.title)}</title>${active.html}`], { type: 'text/html' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${active.title}.html`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
    status.message = 'Exported a sanitized HTML view';
  }

  function hasPendingVisualEdit(tabId: string): boolean {
    return tabId === store.activeId && hasPendingVisualEditIn();
  }

  function undoFromMenu() {
    if (!active) return;
    if (!flushPendingVisualEdit()) return;
    void tick().then(undoVisualChange);
  }

  function redoFromMenu() {
    if (!active) return;
    if (!flushPendingVisualEdit()) return;
    void tick().then(redoVisualChange);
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
      status.message = 'Default-app setup is available in the desktop build';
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
    event.preventDefault();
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
      status.message = 'There is no rendered text to copy for this object';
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
      status.message = 'This Markdown object is stale; refresh the preview before editing';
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
      status.message = 'This code block does not have a safely extractable fence';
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
      status.message = 'This heading link is unavailable until the preview refreshes';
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
      status.message = 'This image has no local asset to reveal';
      return;
    }
    if (!isTauri) {
      status.message = 'Reveal asset is available in the desktop application';
      return;
    }
    try {
      await revealAsset(documentId, target);
      status.message = 'Asset revealed in the file manager';
    } catch (error) {
      status.message = `Could not reveal asset: ${invokeErrorMessage(error)}`;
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
      status.message = 'Replace image is available in the desktop application';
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
        status.message = 'The shared image definition could not be verified; use Raw view';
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
        status.message = `Copied ${relativePath}, but the image syntax could not be patched safely`;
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
    status.message = 'Block properties are ready in the Block ribbon';
  }

  function contextEditBlock() {
    if (!selectContextSpan()) return;
    ribbonFocusTab = 'Block';
    contextMenu = null;
    status.message = 'Block properties are ready in the Block ribbon';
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
      status.message = 'Select a GFM table before using table tools';
      return;
    }
    const result = editGfmTable(active.source, context.tableSelection, action, {
      rowIndex: context.rowIndex,
      columnIndex: context.columnIndex,
    });
    if (!result) {
      status.message = 'This table is not a safely editable GFM pipe table';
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
      status.message = 'This link syntax cannot be safely unlinked';
      contextMenu = null;
      return;
    }
    const label = raw.slice(1, labelEnd);
    const applied = applyVisualDraftPatch(active.source, selection, raw, label);
    if (!applied) {
      status.message = 'This link became stale before it could be unlinked';
      contextMenu = null;
      return;
    }
    recordSourceChange(active.id, active.source, applied.source, shell.editor, applied.selection);
    shell.editor = applied.selection;
    shell.selectedVisual = applied.selection;
    void updateSource(applied.source, true);
    status.message = 'Unlinked the Markdown destination without rewriting the document';
    contextMenu = null;
  }

  async function restoreSelectedRecovery() {
    const recoveryId = dialogs.selectedRecoveryId;
    if (!recoveryId || !isTauri) return;
    const alreadyOpen = store.get(recoveryId);
    if (alreadyOpen?.dirty || hasPendingVisualEdit(recoveryId)) {
      status.message = 'Save or close the current edits before restoring this snapshot';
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
  const surfaceModel: DocumentSurfaceModel = {
    get showWelcome() { return showWelcome; },
    get recentDocuments() { return welcomeRecents(recentDocuments, library.pinned); },
    shortcuts: { open: platformOpenShortcut, quickOpen: platformQuickOpenShortcut, commands: platformCommandsShortcut },
    find,
    get editing() { return editing; },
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
    get renderResetToken() { return visualResetToken; },
    get incrementalCommitMapId() { return incrementalCommitMapId; },
    get incrementalCommitSourceRange() { return incrementalCommitSourceRange; },
    get hoveredSourceSelection() { return hoveredSourceSelection; },
    get externalSourceSelection() { return externalSourceSelection; },
    get renderedMirrorSelection() { return renderedMirrorSelection; },
    get mirrorSourceSelection() { return mirrorSourceSelection; },
    get sourceSelectionActive() { return shell.sourceActive; },
    get compatibilityTarget() { return compatibilityTarget; },
    get compatibilitySummary() { return compatibilitySummary; },
  };
  const surfaceActions: DocumentSurfaceActions = {
    openFile: () => void openFile(),
    openFolder: () => void openFolder(),
    openRecent: (path) => void openRecent(path),
    retryPreview: () => void retryPreview(),
    copySource: () => void copyRendered(),
    exportHtml: () => void exportHtml(),
    revealCompatibilityIssues: () => revealIssues('compatibility'),
    toggleSource: toggleSourceDrawer,
    toggleReaderFullscreen,
    findKeydown: handleFindKeydown,
    findQuery: updateFindQuery,
    findReplacement: (value) => { find.replacement = value; },
    findCaseSensitive: (checked) => find.setCaseSensitive(checked),
    findMove: moveFindMatch,
    findClose: closeFind,
    findReplace: () => replaceFindMatches(false),
    findReplaceAll: () => replaceFindMatches(true),
    incrementalCommitConsumed: consumeIncrementalCommit,
    mapReady: handleRenderedMapReady,
    mapHover: updateVisualHover,
    mapSelect: updateVisualSelection,
    blockEdit: commitVisualBlock,
    visualDraftEdit: applyVisualDraftEdit,
    visualDraftCommit: completeVisualDraft,
    visualStructureEdit: commitVisualStructureEdit,
    visualPaste: (mapId, selection, html, plainText) => void handleVisualPaste(mapId, selection, html, plainText),
    visualEditRejected: (message) => { status.message = message; },
    detailsSummaryEdit: commitDetailsSummary,
    tableEdit: applyTableEdit,
    blockMove: (movingMapId, targetMapId, position) => { moveBlock(movingMapId, targetMapId, position); },
    blockDelete: (mapId) => { deleteBlock(mapId); },
    slashCommand: handleSlashCommand,
    revealSource: revealMapInSource,
    openLink: openLinkTarget,
    openMedia: openMediaPreview,
    sourceHover: updateSourceHover,
    sourceContextMenu: handleSourceContextMenu,
    sourceChange: handleSourceChange,
    sourceSelection: updateSelection,
    sourcePaste: (event) => void handleEditorPaste(event),
    sourceSlashCommand: handleSourceSlashCommand,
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
    retryRecovery: () => void retryRecovery(),
    dismissRecoveryError: () => { dialogs.recoveryError = undefined; },
    cancelShutdown: () => { dialogs.shutdownConfirm = false; },
    finishShutdown: (choice) => void finishShutdown(choice),
    openGithub: () => void openGithub(),
    openProjectLink: (url, label) => void openProjectLink(url, label),
    checkForUpdates: () => void updater.check({ manual: true }),
  };
</script>

<svelte:window onkeydown={handleKeydown} oncontextmenu={handleContextMenu} onpointerdown={handleShellClick} />

<div class="app-shell" class:reader-fullscreen={readerFullscreen} aria-busy={workspaceLoading || dialogs.shutdownBusy} inert={dialogs.blocking || updater.installing || dialogs.legacyOverlayOpen}>
  <AppToolbar
    workspaceName={workspace?.name ?? 'No folder open'}
    documentPath={active?.meta.path ?? workspace?.displayPath ?? 'No folder open'}
    documentTitle={active?.title}
    documentSubtitle={activeSubtitle}
    documentCount={store.tabs.length}
    dirty={active?.dirty ?? false}
    canGoBack={store.canGoBack}
    canGoForward={store.canGoForward}
    paletteShortcut={platformPaletteShortcut}
    editShortcut={platformEditShortcut}
    editing={editing}
    hasActiveDocument={Boolean(active)}
    onBack={goBack}
    onForward={goForward}
    onOpenPalette={openPalette}
    onToggleEditing={toggleEditing}
    onOpenSettings={() => (dialogs.settings = true)}
    viewMode={effectiveViewMode}
    onToggleView={toggleRawView}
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
      tabs={store.tabs}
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
      editing={editing}
      dirty={active.dirty}
      onUndo={undoFromMenu}
      onRedo={redoFromMenu}
      onApply={applySourceEdit}
      onTableEdit={applyTableEdit}
      onSave={saveActive}
      onDoneEditing={finishEditing}
      onFind={openFind}
      onIssues={() => revealIssues('all')}
      onToggleSource={toggleSourceDrawer}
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
      onDepthChange={(depth) => void changeScanDepth(depth)}
      onRefresh={() => { if (workspace) void changeScanDepth(scanDepth); }}
      onOpenTreeNode={openTreeNode}
      onOpenFolder={openFolder}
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
    <div class="view-switcher" role="tablist" aria-label="View mode">
      {#each (['rendered', 'source', 'split'] as const).map((tabMode) => [tabMode, VIEW_MODE_LABELS[tabMode]] as const) as [tabMode, tabLabel] (tabMode)}
        {#if tabMode !== 'split' || layout.splitAllowed}
        <button id={`view-${tabMode}-tab`} class:active={effectiveViewMode === tabMode} type="button" role="tab" aria-selected={effectiveViewMode === tabMode} aria-controls={active ? 'view-mode-panel' : undefined} tabindex={effectiveViewMode === tabMode ? 0 : -1} disabled={!active} onclick={() => setViewMode(tabMode)} onkeydown={handleTablistKeydown}>{tabLabel}</button>
        {/if}
      {/each}
    </div>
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
      <span class="status-version" title="Installed version">{formatVersionLabel(appVersion)}</span>
      {#if active}
        <span class="status-meta" title="Source lines">{metrics.value?.lines ?? 1} lines</span>
        <span class="status-meta" title="Unicode characters, including line breaks">{metrics.value?.characters ?? 0} chars</span>
      {:else}
        <span class="status-meta">Markdown Desktop</span>
      {/if}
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
    tabs={store.tabs}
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
    onMissing={() => { status.message = 'That pinned file is no longer available. Remove its pin from Recent.'; }}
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