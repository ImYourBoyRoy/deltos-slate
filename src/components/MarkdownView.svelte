<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { paintSelectionRanges } from '../lib/selection-highlight';
  import {
    createVisibleTextSourceSelectionProjection,
    sourceSelectionForSpan,
    sourceSelectionsForSpans,
    attachSourceMapIds,
    attachSourceMapIdsAsync,
    type VisibleTextSourceSelectionProjection,
  } from '../lib/source-map';
  import {
    buildSourceIntervalIndex,
    querySourceIntervalOwners,
    type SourceIntervalIndex,
    type SourceSelectionIndex,
  } from '../lib/source-selection-index';
  import {
    buildMappedElementIndex,
    buildMappedElementIndexAsync,
    type MappedElementIndex,
    type MappedSelectionEntry,
  } from '../lib/mapped-element-index';
  import { createPace, type Pace } from '../lib/cooperative';
  import { spanTableFor, spansOfKinds } from '../lib/span-table';
  import { EMPTY_VISUAL_MAP_ID } from '../lib/visual-edit';
  import { enableDetailsSummaryEditing, enableFencedCodeEditing } from '../lib/markdown-view-block-editing';
  import {
    sourceCaretForVisualText,
    sourceSelectionForVisualText,
    sourceOnlyReason,
    wrapTextSelection,
  } from '../lib/markdown-view-dom';
  import { decorateBlockInsertionZones, type BlockInsertionController } from '../lib/markdown-view-insertion';
  import { createBlockControls } from '../lib/markdown-view-block-controls';
  import {
    captureVisualSelection,
    restoreVisualSelection,
    type VisualSelectionSnapshot,
  } from '../lib/markdown-view-render';
  import type { FormatAction, TextSelection } from '../lib/formatting';
  import { filterSlashCommands, type SlashCommand } from '../lib/slash';
  import { decorateRenderedRoot, decorateRenderedRootAsync } from '../lib/markdown-view-decoration';
  import { tryIncrementalBlockCommit } from '../lib/markdown-view-dom-commit';
  import { mountRenderedHtml, shouldChunkRenderedHtml, splitTopLevelHtml } from '../lib/large-document-mount';
  import { renderMathPreview, type RichContentContext } from '../lib/markdown-view-rich-content';
  import { createAttachmentController } from '../lib/markdown-view-attachments';
  import { createRenderedSelectionBridge } from '../lib/markdown-view-rendered-selection';
  import { createVisualBlockController, type VisualBlockSlashBridge } from '../lib/markdown-view-visual-blocks';
  import type { MediaPreview } from '../lib/media-preview';
  import { MediaAssetCache } from '../lib/media-asset-cache';
  import { performanceCount, performanceSpan } from '../lib/performance';
  import { applyVisualSpellcheck } from '../lib/spellcheck';
  import type { VisualStructurePatch } from '../lib/visual-structure';
  import { visualBlockCapabilities } from '../lib/visual-editor-contract';
  import type { TableEditAction } from '../lib/table-edit';
  import { findScroller, READER_NAVIGATING_ATTRIBUTE } from '../lib/reading-position';
  import type { MarkdownProfile, RenderedBlock, SourceMap } from '../lib/types';

  const EMPTY_SOURCE_MAP: SourceMap = { version: 1, sourceHash: '', spans: [] };
  const NO_STRINGS: string[] = [];
  const NO_BLOCKS: RenderedBlock[] = [];
  /** A busy preview is only announced/blocked once it has lasted this long. */
  const SLOW_BUSY_MS = 600;

  interface Props {
    html?: string;
    source?: string;
    /** Source that produced the currently mounted HTML/map pair. */
    renderedSource?: string;
    sourceMap?: SourceMap;
    renderedBlocks?: RenderedBlock[];
    profile?: MarkdownProfile;
    spellcheckEnabled?: boolean;
    spellcheckLocale?: string;
    documentId?: string;
    headingSlugs?: string[];
    allowRemoteImages?: boolean;
    /** The source/map pair is being rendered; the previous DOM stays readable. */
    rendering?: boolean;
    incrementalCommitMapId?: string | undefined;
    incrementalCommitSourceRange?: TextSelection | undefined;
    onIncrementalCommitConsumed?: (mapId: string) => void;
    highlightedMapIds?: string[];
    activeMapIds?: string[];
    hoveredMapIds?: string[];
    selectedMapIds?: string[];
    externalSourceSelection?: TextSelection | null;
    sourceSelectionActive?: boolean;
    editable?: boolean;
    onMapReady?: () => void;
    onMapHover?: (mapId: string | null) => void;
    onMapSelect?: (mapId: string | null, sourceSelection?: TextSelection) => void;
    onBlockEdit?: (mapId: string, text: string, replacementMarkdown?: string) => boolean;
    onVisualDraftEdit?: ((mapId: string, selection: TextSelection, expectedMarkdown: string, replacementMarkdown: string, visualText?: string) => TextSelection | null) | undefined;
    onVisualDraftCommit?: () => void;
    onVisualFormat?: (mapId: string, selection: TextSelection, action: FormatAction) => boolean;
    onVisualStructureEdit?: (patch: VisualStructurePatch) => boolean;
    onVisualPaste?: (mapId: string, selection: TextSelection | null, html: string, plainText: string) => void;
    onVisualEditRejected?: (message: string) => void;
    onDetailsSummaryEdit?: (mapId: string, text: string) => boolean;
    onTableEdit?: (action: TableEditAction, mapId?: string) => void;
    onBlockMove?: (movingMapId: string, targetMapId: string, position: 'before' | 'after') => void;
    onBlockDelete?: (mapId: string) => void;
    onSlashCommand?: (mapId: string, command: SlashCommand, sourceSelection?: TextSelection) => void;
    onRevealSource?: (mapId: string) => void;
    onOpenLink?: (target: string) => void;
    onOpenMedia?: (media: MediaPreview) => void;
    /** The article was (re)mounted and enhanced: the reader runtime attaches here. */
    onRendered?: (host: HTMLElement) => void;
  }

  let {
    html = '',
    source = '',
    renderedSource = '',
    sourceMap = EMPTY_SOURCE_MAP,
    renderedBlocks = NO_BLOCKS,
    profile = 'github',
    spellcheckEnabled = true,
    spellcheckLocale = 'en-US',
    documentId = '',
    headingSlugs = NO_STRINGS,
    allowRemoteImages = true,
    rendering = false,
    incrementalCommitMapId = undefined,
    incrementalCommitSourceRange = undefined,
    onIncrementalCommitConsumed = () => undefined,
    highlightedMapIds = NO_STRINGS,
    activeMapIds = NO_STRINGS,
    hoveredMapIds = NO_STRINGS,
    selectedMapIds = NO_STRINGS,
    externalSourceSelection = null,
    sourceSelectionActive = false,
    editable = false,
    onMapReady = () => undefined,
    onMapHover = () => undefined,
    onMapSelect = () => undefined,
    onBlockEdit = () => false,
    onVisualDraftEdit = undefined,
    onVisualDraftCommit = () => undefined,
    onVisualFormat = () => false,
    onVisualStructureEdit = () => false,
    onVisualPaste = () => undefined,
    onVisualEditRejected = () => undefined,
    onDetailsSummaryEdit = () => false,
    onTableEdit = () => undefined,
    onBlockMove = () => undefined,
    onBlockDelete = () => undefined,
    onSlashCommand = () => undefined,
    onRevealSource = () => undefined,
    onOpenLink = () => undefined,
    onOpenMedia = () => undefined,
    onRendered = () => undefined,
  }: Props = $props();

  let committedBlocks: RenderedBlock[] = [];
  let lastMountedDocumentId: string | undefined;

  function applyVisualDraftEdit(
    mapId: string,
    selection: TextSelection,
    expectedMarkdown: string,
    replacementMarkdown: string,
    visualText?: string,
  ): TextSelection | null {
    if (onVisualDraftEdit) {
      return onVisualDraftEdit(mapId, selection, expectedMarkdown, replacementMarkdown, visualText);
    }
    // Keep the component-level callback compatible with the pre-coordinator
    // API. The application callback above owns the full source transaction;
    // this fallback is for embedders that only provide onBlockEdit.
    const text = visualText ?? expectedMarkdown;
    const isTaskMarkdown = /^\s*[-+*]\s+\[[ xX]\]\s*/.test(expectedMarkdown)
      || /^\s*[-+*]\s+\[[ xX]\]\s*/.test(replacementMarkdown);
    const legacyReplacement = mapId === EMPTY_VISUAL_MAP_ID
      || (/^\s*[-+*]\s/.test(expectedMarkdown) && !isTaskMarkdown)
      ? undefined
      : replacementMarkdown;
    return onBlockEdit(mapId, text, legacyReplacement)
      ? { from: selection.from, to: selection.from + replacementMarkdown.length }
      : null;
  }

  // Element refs are bound once at mount; they are `$state` so the effects
  // below wake when they arrive, and typed non-null because every consumer
  // guards on `host`/`shell` being connected before use.
  let host = $state<HTMLElement>(undefined as unknown as HTMLElement);
  let shell = $state<HTMLElement>(undefined as unknown as HTMLElement);
  let slashMenu = $state<HTMLElement>();
  let slashOpen = $state(false);
  let slashQuery = $state('');
  let slashIndex = $state(0);
  let slashTargetMapId: string | undefined;
  let slashTargetElement: HTMLElement | undefined;
  let slashOriginalHtml = '';
  let slashSourceSelection: TextSelection | undefined;
  let filteredSlashCommands = $derived(filterSlashCommands(slashQuery, profile));
  let rendered = '';
  let renderVersion = 0;
  let mounting = $state(false);
  let slowBusy = $state(false);
  let busy = $derived(rendering || mounting);
  let readOnlyLargeDocument = $derived(!editable && shouldChunkRenderedHtml(html, renderedBlocks));
  let sourceRevealButton: HTMLButtonElement | undefined;
  let tableToolbar: HTMLDivElement | undefined;
  let tableToolbarTarget: HTMLElement | undefined;
  let blockHandleLayer: HTMLDivElement | undefined;
  let blockHandleByMapId = new Map<string, HTMLElement>();
  let blockHandleCleanup: (() => void)[] = [];
  let blockHandleUpdate: ((sourceMap: SourceMap) => boolean) | undefined;
  let rebuildBlockHandles: (() => void) | undefined;
  let insertionZoneController: BlockInsertionController | undefined;
  let mapTooltip: HTMLDivElement | undefined;
  let mapTooltipTarget: HTMLElement | undefined;
  let mapTooltipTimer: number | undefined;
  let sourceSelectionDecorations: HTMLSpanElement[] = [];
  let clearRangeHighlight: (() => void) | null = null;
  let sourceSelectionElements: HTMLElement[] = [];
  let lastEnhancedHtml = '';
  let lastEnhancedSource = '';
  let lastEnhancedSourceMap: SourceMap = EMPTY_SOURCE_MAP;
  let lastEnhancedSourceHash = '';
  let lastEnhancedEditable = false;
  let lastEnhancedRemoteImages = true;
  const mediaAssetCache = new MediaAssetCache();
  let mappedElementIndex = new Map<string, HTMLElement[]>();
  let mappedSpanIndex: ReadonlyMap<string, SourceMap['spans'][number]> = new Map();
  let mappedSourceSelectionIndex: SourceSelectionIndex = {
    byMapId: new Map(), spansByMapId: new Map(), byKind: new Map(), entries: [], visualEntries: [],
    visualIntervalIndex: { entries: [], prefixMaxTo: [] },
  };
  let mappedSelectionEntries: MappedSelectionEntry[] = [];
  let mappedSelectionIntervalIndex: SourceIntervalIndex<MappedSelectionEntry> = buildSourceIntervalIndex([]);
  let mappedElementIndexRevision = 0;
  let highlightFrame: number | undefined;
  let externalSelectionFrame: number | undefined;
  let lastExternalSourceSelectionKey: string | null | undefined;
  let lastExternalSourceScrollKey: string | null = null;
  /** `from:to` of the selection the view last scrolled for: a re-index of the same selection never scrolls again. */
  let lastExternalSourceRangeKey: string | null = null;
  let pendingExternalSourceSelection: TextSelection | null | undefined;
  let pendingVisualCaret: TextSelection | null = null;
  let pendingVisualSelection: VisualSelectionSnapshot | null = null;
  let externalSourceSelectionSchedule: (() => void) | undefined;
  const visibleTextSourceMappers = new WeakMap<HTMLElement, {
    revision: number;
    projection: VisibleTextSourceSelectionProjection;
  }>();
  let lastHighlightState = {
    highlighted: new Set<string>(),
    active: new Set<string>(),
    hovered: new Set<string>(),
    selected: new Set<string>(),
  };
  let mountedSpellcheckKey = '';
  const activeSpellcheckElements = new Set<HTMLElement>();

  function activateVisualSpellcheck(element: HTMLElement): void {
    if (!element.isConnected || element.closest('pre, code')) return;
    if (!spellcheckEnabled) {
      activeSpellcheckElements.delete(element);
      applyVisualSpellcheck(element, false, spellcheckLocale);
      return;
    }
    activeSpellcheckElements.add(element);
    applyVisualSpellcheck(element, true, spellcheckLocale);
  }

  function updateMountedSpellcheck(): void {
    if (!host) return;
    const key = `${spellcheckEnabled}:${spellcheckLocale}`;
    if (key === mountedSpellcheckKey) return;
    mountedSpellcheckKey = key;
    // Keep the article root off so the browser does not spell-check every
    // rendered paragraph in a large document. Focused prose blocks opt in
    // through the delegated focus handler; code surfaces remain excluded.
    host.setAttribute('spellcheck', 'false');
    host.setAttribute('lang', spellcheckLocale || 'en-US');
    for (const element of activeSpellcheckElements) {
      if (!element.isConnected || !host.contains(element)) {
        activeSpellcheckElements.delete(element);
        continue;
      }
      applyVisualSpellcheck(element, spellcheckEnabled, spellcheckLocale);
    }
  }

  // ------------------------------------------------------------------ controllers

  const attachments = createAttachmentController({
    documentId: () => documentId,
    allowRemoteMedia: () => allowRemoteImages,
    isEditable: () => editable,
    onOpenMedia: (media) => onOpenMedia(media),
    onOpenLink: (target) => onOpenLink(target),
    onRejected: (message) => onVisualEditRejected(message),
    mediaCache: mediaAssetCache,
  });

  const selectionBridge = createRenderedSelectionBridge({
    selectionIndex: () => mappedSourceSelectionIndex,
    committedSource: () => renderedSource || source,
    liveSource: () => source,
    sourceMap: () => sourceMap,
    projectionFor: (element, kind, markdown, visibleText) => visibleTextSourceProjectionFor(element, kind, markdown, visibleText),
    onMapHover: (mapId) => onMapHover(mapId),
    onMapSelect: (mapId, selection) => onMapSelect(mapId, selection),
    onOpenMedia: (media) => onOpenMedia(media),
    positionSourceReveal: (target) => positionSourceReveal(target),
    positionTableToolbar: (target) => positionTableToolbar(target),
    scheduleMapTooltip: (target, immediate) => scheduleMapTooltip(target, immediate),
    activateVisualSpellcheck: (element) => activateVisualSpellcheck(element),
  });

  const slashBridge: VisualBlockSlashBridge = {
    isActiveFor: (mapId) => slashOpen && slashTargetMapId === mapId,
    isTarget: (element) => slashTargetElement === element,
    targetMapId: () => slashTargetMapId,
    navigate: (delta) => {
      if (!filteredSlashCommands.length) return;
      slashIndex = (slashIndex + delta + filteredSlashCommands.length) % filteredSlashCommands.length;
      updateSlashAccessibility();
    },
    choose: () => chooseSlashCommand(),
    cancel: () => cancelSlashMenu(),
    open: (element, mapId, query, originalHtml) => openSlashMenu(element, mapId, query, originalHtml),
    close: () => closeSlashMenu(),
  };

  const visualBlocks = createVisualBlockController({
    host: () => host,
    revision: () => ({ source: lastEnhancedSource, sourceMap: lastEnhancedSourceMap }),
    liveSource: () => source,
    selectionFor: (mapId) => mappedSourceSelectionIndex.byMapId.get(mapId),
    applyDraftEdit: (mapId, selection, expectedMarkdown, replacementMarkdown, visualText) =>
      applyVisualDraftEdit(mapId, selection, expectedMarkdown, replacementMarkdown, visualText),
    callbacks: () => ({
      onBlockEdit,
      onVisualDraftCommit,
      onVisualFormat,
      onVisualStructureEdit,
      onVisualPaste,
      onVisualEditRejected,
    }),
    slash: slashBridge,
    setPendingVisualCaret: (selection) => { pendingVisualCaret = selection; },
    sourceSelectionForPaste: (element, sourceForRender, sourceMapForRender) =>
      sourceSelectionForVisualPaste(element, sourceForRender, sourceMapForRender),
  });

  // ---------------------------------------------------------------------- effects

  // Delegated listeners are attached once per host. Everything per block or
  // per link is resolved from the event target at event time.
  $effect(() => {
    const currentHost = host;
    if (!currentHost) return;
    const detach = untrack(() => [
      // Links first: the former per-anchor handler ran before the host's click handler.
      attachments.attachLinks(currentHost),
      selectionBridge.attach(currentHost),
      visualBlocks.attach(currentHost),
    ]);
    return () => {
      detach.forEach((fn) => fn());
      teardown();
    };
  });

  $effect(() => {
    // Source edits invalidate the map before the debounced Rust render
    // completes. Keep the last valid preview in place during that interval;
    // rebuilding the entire DOM against old HTML once per source keystroke
    // made the packaged editor feel sluggish and briefly removed the user's
    // visual selection. A valid map/hash is the commit point for a new
    // rendered surface.
    const currentHost = host;
    const currentMap = sourceMap;
    const currentHtml = html;
    const currentEditable = editable;
    const remoteAllowed = allowRemoteImages;
    const sourceForRender = renderedSource || source;
    if (!currentHost || currentMap.version !== 1 || !currentMap.sourceHash) return;
    if (currentHtml === lastEnhancedHtml
      && currentMap.sourceHash === lastEnhancedSourceHash
      && currentEditable === lastEnhancedEditable
      && remoteAllowed === lastEnhancedRemoteImages) return;
    // Rust already runs Ammonia on this HTML before it reaches the webview.
    // Re-sanitizing the full document on every render was a major typing cost.
    rendered = currentHtml;
    lastEnhancedHtml = currentHtml;
    lastEnhancedSourceHash = currentMap.sourceHash;
    lastEnhancedEditable = currentEditable;
    lastEnhancedRemoteImages = remoteAllowed;
    const nextVersion = renderVersion + 1;
    renderVersion = nextVersion;
    mounting = true;
    queueMicrotask(() => void enhance(remoteAllowed, nextVersion, sourceForRender, currentMap, currentEditable));
  });

  $effect(() => {
    if (!host) return;
    const nextHighlightedMapIds = highlightedMapIds;
    const nextActiveMapIds = activeMapIds;
    const nextHoveredMapIds = hoveredMapIds;
    const nextSelectedMapIds = selectedMapIds;
    if (highlightFrame !== undefined) cancelAnimationFrame(highlightFrame);
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = undefined;
      if (!host || !host.isConnected) return;
      applyMapHighlights(nextHighlightedMapIds, nextActiveMapIds, nextHoveredMapIds, nextSelectedMapIds);
    });
  });

  $effect(() => {
    if (!host) return;
    void spellcheckEnabled;
    void spellcheckLocale;
    untrack(updateMountedSpellcheck);
  });

  $effect(() => {
    if (!host) return;
    const nextExternalSourceSelection = externalSourceSelection;
    if (externalSelectionFrame !== undefined) cancelAnimationFrame(externalSelectionFrame);
    externalSelectionFrame = requestAnimationFrame(() => {
      externalSelectionFrame = undefined;
      scheduleExternalSourceSelection(nextExternalSourceSelection);
    });
  });

  // Only a genuinely long render/mount is announced or blocks interaction;
  // routine re-renders while typing neither flash a status nor go inert.
  $effect(() => {
    if (!busy) {
      slowBusy = false;
      return;
    }
    const timer = window.setTimeout(() => { slowBusy = true; }, SLOW_BUSY_MS);
    return () => window.clearTimeout(timer);
  });

  function clearBlockHandles() {
    blockHandleCleanup.forEach((cleanup) => cleanup());
    blockHandleCleanup = [];
    blockHandleByMapId.clear();
    blockHandleUpdate = undefined;
    blockHandleLayer?.remove();
    blockHandleLayer = undefined;
    rebuildBlockHandles = undefined;
  }

  function teardown(preserveInteractiveSurfaces = false) {
    if (highlightFrame !== undefined) {
      cancelAnimationFrame(highlightFrame);
      highlightFrame = undefined;
    }
    if (externalSelectionFrame !== undefined) {
      cancelAnimationFrame(externalSelectionFrame);
      externalSelectionFrame = undefined;
    }
    externalSourceSelectionSchedule?.();
    externalSourceSelectionSchedule = undefined;
    pendingExternalSourceSelection = undefined;
    clearExternalSourceSelection();
    attachments.disconnect();
    if (!preserveInteractiveSurfaces) {
      clearBlockHandles();
      insertionZoneController?.();
      insertionZoneController = undefined;
    }
    tableToolbar?.remove();
    tableToolbar = undefined;
    tableToolbarTarget = undefined;
    hideMapTooltip();
    sourceRevealButton?.remove();
    sourceRevealButton = undefined;
    mappedElementIndex = new Map();
    mappedSpanIndex = new Map();
    mappedSourceSelectionIndex = {
      byMapId: new Map(), spansByMapId: new Map(), byKind: new Map(), entries: [], visualEntries: [],
      visualIntervalIndex: { entries: [], prefixMaxTo: [] },
    };
    mappedSelectionEntries = [];
    mappedSelectionIntervalIndex = buildSourceIntervalIndex([]);
    selectionBridge.reset();
    lastExternalSourceSelectionKey = undefined;
    lastExternalSourceScrollKey = null;
    lastExternalSourceRangeKey = null;
    lastHighlightState = {
      highlighted: new Set(),
      active: new Set(),
      hovered: new Set(),
      selected: new Set(),
    };
    activeSpellcheckElements.clear();
    closeSlashMenu();
  }

  function hideMapTooltip() {
    if (mapTooltipTimer !== undefined) {
      window.clearTimeout(mapTooltipTimer);
      mapTooltipTimer = undefined;
    }
    mapTooltipTarget?.removeAttribute('aria-describedby');
    mapTooltipTarget = undefined;
    mapTooltip?.remove();
    mapTooltip = undefined;
  }

  function scheduleMapTooltip(target: HTMLElement | null, immediate = false) {
    const mapId = target?.dataset.mapId;
    if (mapId && mapTooltipTarget?.dataset.mapId === mapId && mapTooltip) return;
    hideMapTooltip();
    const message = target?.dataset.mapTooltip;
    if (!target || !message || !shell) return;
    mapTooltipTimer = window.setTimeout(() => {
      mapTooltipTimer = undefined;
      const tooltip = document.createElement('div');
      tooltip.id = 'markdown-map-tooltip';
      tooltip.className = 'markdown-map-tooltip';
      tooltip.setAttribute('role', 'tooltip');
      tooltip.textContent = message;
      shell.append(tooltip);
      target.setAttribute('aria-describedby', tooltip.id);
      mapTooltip = tooltip;
      mapTooltipTarget = target;
      const shellRect = shell.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const tooltipRect = tooltip.getBoundingClientRect();
      const left = Math.min(
        Math.max(8, targetRect.left - shellRect.left),
        Math.max(8, shellRect.width - tooltipRect.width - 8),
      );
      const above = targetRect.top - shellRect.top - tooltipRect.height - 8;
      const top = above >= 8
        ? above
        : targetRect.bottom - shellRect.top + 8;
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${Math.max(8, top)}px`;
    }, immediate ? 0 : 360);
  }

  function positionSlashMenu() {
    if (!slashMenu || !slashTargetElement || !shell) return;
    const shellRect = shell.getBoundingClientRect();
    const targetRect = slashTargetElement.getBoundingClientRect();
    slashMenu.style.left = `${Math.max(8, targetRect.left - shellRect.left)}px`;
    slashMenu.style.top = `${Math.max(8, targetRect.bottom - shellRect.top + 6)}px`;
  }

  function openSlashMenu(
    element: HTMLElement,
    mapId: string,
    query: string,
    originalHtml: string,
    sourceSelection?: TextSelection,
  ) {
    slashTargetElement = element;
    slashTargetMapId = mapId;
    // The input event fires after contentEditable has already replaced the
    // block with the slash token. Use the closure's pre-edit HTML snapshot so
    // Cancel/command selection cannot lose supported inline markup.
    slashOriginalHtml = originalHtml;
    slashSourceSelection = sourceSelection;
    slashQuery = query;
    slashIndex = 0;
    slashOpen = true;
    updateSlashAccessibility();
    void tick().then(positionSlashMenu);
  }

  function updateSlashAccessibility() {
    const target = slashTargetElement;
    if (!target || !slashOpen) return;
    const active = filteredSlashCommands[slashIndex];
    target.setAttribute('aria-controls', 'markdown-slash-menu');
    target.setAttribute('aria-expanded', 'true');
    target.setAttribute('aria-autocomplete', 'list');
    if (active) target.setAttribute('aria-activedescendant', `slash-command-${active.id}`);
    else target.removeAttribute('aria-activedescendant');
  }

  function closeSlashMenu() {
    if (slashTargetElement) {
      slashTargetElement.removeAttribute('aria-controls');
      slashTargetElement.removeAttribute('aria-expanded');
      slashTargetElement.removeAttribute('aria-autocomplete');
      slashTargetElement.removeAttribute('aria-activedescendant');
    }
    slashOpen = false;
    slashQuery = '';
    slashIndex = 0;
    slashTargetMapId = undefined;
    slashTargetElement = undefined;
    slashOriginalHtml = '';
    slashSourceSelection = undefined;
  }

  function cancelSlashMenu() {
    const target = slashTargetElement;
    if (target) {
      target.innerHTML = slashOriginalHtml;
      target.dataset.visualDirty = 'false';
      target.focus();
    }
    closeSlashMenu();
  }

  function chooseSlashCommand(commandId?: SlashCommand) {
    const option = commandId
      ? filteredSlashCommands.find((command) => command.id === commandId)
      : filteredSlashCommands[slashIndex];
    const mapId = slashTargetMapId;
    const target = slashTargetElement;
    const sourceSelection = slashSourceSelection;
    if (!option || !mapId) return;
    if (target) {
      // Restore the exact pre-command DOM before blur. Restoring only
      // textContent would strip inline markup and could cause the blur
      // serializer to persist that loss before the source patch runs.
      target.innerHTML = slashOriginalHtml;
      target.blur();
    }
    closeSlashMenu();
    if (sourceSelection) onSlashCommand(mapId, option.id, sourceSelection);
    else onSlashCommand(mapId, option.id);
  }

  function positionSourceReveal(target: HTMLElement | null) {
    if (!editable || !target || !host || !target.dataset.mapId) {
      sourceRevealButton?.remove();
      sourceRevealButton = undefined;
      return;
    }
    const kind = target.dataset.mapKind;
    const mapId = target.dataset.mapId;
    if (kind === 'code_block' || kind === 'diagram') {
      sourceRevealButton?.remove();
      sourceRevealButton = undefined;
      return;
    }
    // Kind alone is not an edit capability. A paragraph containing unsupported
    // inline syntax remains source-only even though its AST kind is still
    // "paragraph". Images are allowed when the rich serializer has opted the
    // block into visual editing.
    const visualEditable = target.dataset.visualEditable === 'true';
    const capabilities = visualBlockCapabilities(kind);
    // A kind can be generally text-editable while one concrete instance is
    // still source-assisted (nested lists, hard breaks, or other structural
    // children). Only hide the escape hatch when this exact element is
    // visually editable or has a dedicated property editor.
    if (!kind || visualEditable || capabilities.properties) {
      sourceRevealButton?.remove();
      sourceRevealButton = undefined;
      return;
    }
    if (!sourceRevealButton) {
      sourceRevealButton = document.createElement('button');
      sourceRevealButton.type = 'button';
      sourceRevealButton.className = 'source-reveal';
      sourceRevealButton.textContent = 'Edit in source';
      sourceRevealButton.setAttribute('aria-label', 'Edit this block in the Markdown source');
      sourceRevealButton.addEventListener('pointerdown', (event) => event.stopPropagation());
      sourceRevealButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (sourceRevealButton?.dataset.mapId) onRevealSource(sourceRevealButton.dataset.mapId);
      });
      host.append(sourceRevealButton);
    }
    const hostRect = host.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const reason = sourceOnlyReason(target);
    sourceRevealButton.dataset.mapId = mapId;
    sourceRevealButton.title = `${reason}. Edit in source to preserve it.`;
    sourceRevealButton.style.left = `${Math.max(6, targetRect.right - hostRect.left - 108)}px`;
    sourceRevealButton.style.top = `${Math.max(6, targetRect.top - hostRect.top + 6)}px`;
  }

  function positionTableToolbar(target: HTMLElement | null) {
    if (!editable || !target || target.dataset.mapKind !== 'table_cell' || !target.dataset.mapId || !shell) {
      tableToolbar?.remove();
      tableToolbar = undefined;
      tableToolbarTarget = undefined;
      return;
    }
    const table = target.closest<HTMLTableElement>('table');
    if (!table) return;
    if (!tableToolbar || tableToolbarTarget !== target) {
      tableToolbar?.remove();
      tableToolbar = document.createElement('div');
      tableToolbar.className = 'table-toolbar';
      tableToolbar.setAttribute('role', 'toolbar');
      tableToolbar.setAttribute('aria-label', 'Table editing controls');
      const controls: Array<[TableEditAction, string, string]> = [
        ['add-row', '+ Row', 'Add a row after the selected table row'],
        ['delete-row', '− Row', 'Delete the selected table row'],
        ['move-row-up', '↑', 'Move the selected table row up'],
        ['move-row-down', '↓', 'Move the selected table row down'],
        ['add-column', '+ Col', 'Add a column after the selected table column'],
        ['delete-column', '− Col', 'Delete the selected table column'],
        ['move-column-left', '←', 'Move the selected table column left'],
        ['move-column-right', '→', 'Move the selected table column right'],
      ];
      controls.forEach(([action, label, description]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.title = description;
        button.setAttribute('aria-label', description);
        button.addEventListener('pointerdown', (event) => event.stopPropagation());
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          onTableEdit(action, target.dataset.mapId);
        });
        tableToolbar?.append(button);
      });
      shell.append(tableToolbar);
      tableToolbarTarget = target;
    }
    const shellRect = shell.getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    const toolbarRect = tableToolbar.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, tableRect.right - shellRect.left - toolbarRect.width),
      Math.max(8, shellRect.width - toolbarRect.width - 8),
    );
    const above = tableRect.top - shellRect.top - toolbarRect.height - 8;
    const previousElement = table.previousElementSibling;
    const previousBottom = previousElement instanceof HTMLElement
      ? previousElement.getBoundingClientRect().bottom - shellRect.top + 4
      : 8;
    const top = above >= Math.max(8, previousBottom)
      ? above
      : tableRect.bottom - shellRect.top + 8;
    tableToolbar.style.left = `${left}px`;
    tableToolbar.style.top = `${Math.max(8, top)}px`;
  }

  function applyMapHighlights(
    highlighted: string[],
    active: string[],
    hovered: string[],
    selected: string[],
    force = false,
  ) {
    if (!host || !host.isConnected) return;
    const highlightedSet = new Set(highlighted);
    const activeSet = new Set(active);
    const hoveredSet = new Set(hovered);
    const selectedSet = new Set(selected);
    const sameSet = (left: Set<string>, right: Set<string>) =>
      left.size === right.size && [...left].every((value) => right.has(value));
    if (!force && sameSet(lastHighlightState.highlighted, highlightedSet)
      && sameSet(lastHighlightState.active, activeSet)
      && sameSet(lastHighlightState.hovered, hoveredSet)
      && sameSet(lastHighlightState.selected, selectedSet)) {
      return;
    }
    // A forced pass re-applies state to freshly mounted elements: only ids in
    // a current or previous set can carry a class, so it never needs to toggle
    // every mapped element (tens of thousands on a large document).
    const changedMapIds = new Set(force ? [
      ...lastHighlightState.highlighted,
      ...lastHighlightState.active,
      ...lastHighlightState.hovered,
      ...lastHighlightState.selected,
      ...highlightedSet,
      ...activeSet,
      ...hoveredSet,
      ...selectedSet,
    ] : [
      ...lastHighlightState.highlighted,
      ...lastHighlightState.active,
      ...lastHighlightState.hovered,
      ...lastHighlightState.selected,
      ...highlightedSet,
      ...activeSet,
      ...hoveredSet,
      ...selectedSet,
    ]);
    changedMapIds.forEach((mapId) => {
      (mappedElementIndex.get(mapId) ?? []).forEach((element) => {
        element.classList.toggle('map-find-hit', highlightedSet.has(mapId));
        element.classList.toggle('map-find-active', activeSet.has(mapId));
        element.classList.toggle('map-hover', hoveredSet.has(mapId));
        element.classList.toggle('map-selected', selectedSet.has(mapId));
      });
      blockHandleByMapId.get(mapId)?.classList.toggle('is-selected', selectedSet.has(mapId));
    });
    lastHighlightState = {
      highlighted: highlightedSet,
      active: activeSet,
      hovered: hoveredSet,
      selected: selectedSet,
    };
  }

  function rebuildMappedElementIndex(sourceForRender: string = renderedSource || source, sourceMapForRender: SourceMap = sourceMap) {
    const finishIndex = performanceSpan('rendered-map.index', {
      sourceBytes: sourceForRender.length,
      mappedSpans: spanTableFor(sourceMapForRender).length,
    });
    applyMappedElementIndex(buildMappedElementIndex(host, sourceForRender, sourceMapForRender));
    finishIndex();
  }

  function applyMappedElementIndex(index: MappedElementIndex) {
    mappedElementIndexRevision += 1;
    mappedElementIndex = index.elements;
    mappedSourceSelectionIndex = index.selection;
    mappedSpanIndex = index.spans;
    mappedSelectionEntries = index.entries;
    mappedSelectionIntervalIndex = index.interval;
  }

  /** Time-sliced `rebuildMappedElementIndex` for large documents; false when superseded. */
  async function rebuildMappedElementIndexAsync(
    sourceForRender: string,
    sourceMapForRender: SourceMap,
    pace: Pace,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const finishIndex = performanceSpan('rendered-map.index', {
      sourceBytes: sourceForRender.length,
      mappedSpans: spanTableFor(sourceMapForRender).length,
      sliced: true,
    });
    const index = await buildMappedElementIndexAsync(host, sourceForRender, sourceMapForRender, pace, isCurrent);
    finishIndex();
    if (!index || !isCurrent()) return false;
    applyMappedElementIndex(index);
    return true;
  }

  function clearExternalSourceSelection() {
    clearRangeHighlight?.();
    clearRangeHighlight = null;
    sourceSelectionDecorations.forEach((decoration) => {
      const parent = decoration.parentNode;
      if (!parent) return;
      while (decoration.firstChild) parent.insertBefore(decoration.firstChild, decoration);
      decoration.remove();
    });
    sourceSelectionDecorations = [];
    sourceSelectionElements.forEach((element) => {
      element.classList.remove('map-source-selected');
    });
    sourceSelectionElements = [];
  }

  function visibleTextSourceProjectionFor(
    element: HTMLElement,
    kind: string,
    markdown: string,
    visibleText: string,
  ): VisibleTextSourceSelectionProjection {
    const cached = visibleTextSourceMappers.get(element);
    if (cached?.revision === mappedElementIndexRevision) return cached.projection;
    const projection = createVisibleTextSourceSelectionProjection(kind, markdown, visibleText);
    visibleTextSourceMappers.set(element, { revision: mappedElementIndexRevision, projection });
    return projection;
  }

  function sourceSelectionForVisualPaste(
    element: HTMLElement,
    sourceForRender: string,
    sourceMapForRender: SourceMap,
  ): TextSelection | null {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !element.contains(selection.anchorNode)) return null;
    const mapId = element.dataset.mapId;
    if (!mapId) return null;
    const block = sourceSelectionForSpan(sourceForRender, sourceMapForRender, mapId, sourceMapForRender.sourceHash);
    if (!block) return null;
    const projection = visibleTextSourceProjectionFor(
      element,
      element.dataset.mapKind ?? '',
      sourceForRender.slice(block.from, block.to),
      element.textContent ?? '',
    );
    const selected = sourceSelectionForVisualText(
      element,
      selection,
      sourceForRender,
      sourceMapForRender,
      block,
      projection,
    );
    if (selected) return selected;
    const caret = sourceCaretForVisualText(
      element,
      selection,
      sourceForRender,
      sourceMapForRender,
      block,
      projection,
    );
    return caret === null ? null : { from: caret, to: caret };
  }

  function scheduleExternalSourceSelection(selection: TextSelection | null) {
    pendingExternalSourceSelection = selection;
    if (externalSourceSelectionSchedule) return;
    const applyLatest = () => {
      externalSourceSelectionSchedule = undefined;
      const nextSelection = pendingExternalSourceSelection;
      pendingExternalSourceSelection = undefined;
      applyExternalSourceSelection(nextSelection ?? null);
    };
    if (typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(applyLatest);
      externalSourceSelectionSchedule = () => window.cancelAnimationFrame(frame);
    } else {
      const timer = window.setTimeout(applyLatest, 0);
      externalSourceSelectionSchedule = () => window.clearTimeout(timer);
    }
  }

  /**
   * A mirrored selection that is already on screen stays put; moving it would shift the pane under
   * the reader and, with linked scrolling, drag the other pane along. A block taller than the pane
   * counts as in view once it fills it.
   */
  function elementFullyInView(element: HTMLElement): boolean {
    const scroller = findScroller(host);
    if (!scroller) return false;
    const frame = scroller.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    if (box.height === 0) return false;
    const margin = Math.min(24, frame.height / 8);
    return box.top >= frame.top + margin && box.bottom <= frame.bottom - margin;
  }

  function applyExternalSourceSelection(selection: TextSelection | null) {
    if (!host || !host.isConnected) return;
    performanceCount('source-selection.projection-requested');
    const selectionIsValid = Boolean(selection && selection.from < selection.to
      && sourceMap.version === 1 && sourceMap.sourceHash);
    const selectionKey = selectionIsValid && selection
      ? `${mappedElementIndexRevision}:${selection.from}:${selection.to}`
      : null;
    if (selectionKey === lastExternalSourceSelectionKey) return;
    // While source typing is debounced, the old DOM intentionally remains
    // mounted but its map is invalid. Do not scan that stale DOM on every
    // keystroke; a new valid render is the only safe selection commit point.
    if (!selectionIsValid || !selection) {
      clearExternalSourceSelection();
      lastExternalSourceSelectionKey = selectionKey;
      lastExternalSourceScrollKey = null;
      lastExternalSourceRangeKey = null;
      return;
    }
    clearExternalSourceSelection();
    lastExternalSourceSelectionKey = selectionKey;

    // Entries are built in source-map order but sorted here by span length.
    // Most selections are inside one mapped object; resolve that common case
    // without allocating/filtering the entire mapped DOM index.
    const containing = mappedSelectionEntries.find((candidate) =>
      candidate.selection.from <= selection.from && candidate.selection.to >= selection.to);
    const owners = containing
      ? [containing]
      : querySourceIntervalOwners(mappedSelectionIntervalIndex, selection);
    const scrollKey = owners.map((owner) => owner.mapId).join('|');
    // A layout change (full screen, rotation, a font-scale change) re-indexes the same selection;
    // that must not drag the reader back to a stale selection somewhere else in the document.
    const rangeKey = `${selection.from}:${selection.to}`;
    const selectionMoved = rangeKey !== lastExternalSourceRangeKey;
    const shouldScroll = ((!sourceSelectionActive && selectionMoved) || scrollKey !== lastExternalSourceScrollKey)
      && !host.hasAttribute(READER_NAVIGATING_ATTRIBUTE);
    lastExternalSourceRangeKey = rangeKey;
    const scrollTarget = owners[0]?.ownerElement ?? owners[0]?.element;
    if (shouldScroll && scrollTarget?.scrollIntoView && !elementFullyInView(scrollTarget)) {
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      scrollTarget.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    }
    lastExternalSourceScrollKey = scrollKey;
    const textRanges: Array<{ element: HTMLElement; selection: TextSelection }> = [];
    owners.forEach((owner) => {
      // One source span may own several rendered nodes. Raw HTML links/images
      // are the important example: the object node and its surrounding visual
      // paragraph are both mapped to the same trusted ID. Project the source
      // selection onto the complete group so either pane visibly identifies
      // the same object and its rendered context.
      const mappedElements = mappedElementIndex.get(owner.mapId) ?? [owner.ownerElement, owner.element];
      mappedElements.forEach((element) => {
        if (element.classList.contains('map-source-selected')) return;
        element.classList.add('map-source-selected');
        sourceSelectionElements.push(element);
      });
      const blockMarkdown = (renderedSource || source).slice(owner.selection.from, owner.selection.to);
      const visibleText = owner.element.textContent ?? '';
      const visibleSelectionProjection = visibleTextSourceProjectionFor(
        owner.element,
        owner.element.dataset.mapKind ?? owner.kind,
        blockMarkdown,
        visibleText,
      );
      const visibleSelection = visibleSelectionProjection.sourceToVisible(
        Math.max(selection.from, owner.selection.from) - owner.selection.from,
        Math.min(selection.to, owner.selection.to) - owner.selection.from,
      );
      // Browser ranges paint editable text without introducing markup into
      // the next visual edit. Raw HTML objects keep their mapped owner cue.
      if (visibleSelection
        && !['html_block', 'html_layout_table', 'html_link', 'html_image', 'html_video', 'html_iframe'].includes(owner.kind)) {
        textRanges.push({ element: owner.element, selection: visibleSelection });
      }
    });
    clearRangeHighlight = paintSelectionRanges(textRanges);
    if (!clearRangeHighlight) {
      // Older webviews retain the non-editable fallback; editable DOM must
      // never acquire decoration markup that could leak into source edits.
      textRanges.forEach(({ element, selection }) => {
        if (!sourceSelectionActive && !element.isContentEditable) {
          sourceSelectionDecorations.push(...wrapTextSelection(element, selection).decorations);
        }
      });
    }
    performanceCount('source-selection.projected', owners.length);
  }

  function decorateBlockHandles(sourceMapForRender: SourceMap) {
    const controls = createBlockControls({
      host,
      sourceMap: sourceMapForRender,
      selectedMapIds,
      onBlockMove,
      onBlockDelete,
    });
    if (!controls) return;
    blockHandleLayer = controls.layer;
    blockHandleByMapId = controls.byMapId;
    blockHandleCleanup = [controls.cleanup];
    blockHandleUpdate = controls.update;
    rebuildBlockHandles = () => {
      clearBlockHandles();
      decorateBlockHandles(sourceMapForRender);
    };
  }

  function placeCaretAtVisibleOffset(element: HTMLElement, offset: number): boolean {
    const selection = window.getSelection();
    if (!selection) return false;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = Math.max(0, offset);
    let current = walker.nextNode();
    while (current) {
      if (current instanceof Text) {
        if (remaining <= current.data.length) {
          const range = document.createRange();
          range.setStart(current, remaining);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
          element.focus();
          return true;
        }
        remaining -= current.data.length;
      }
      current = walker.nextNode();
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    element.focus();
    return true;
  }

  function restorePendingVisualCaret(sourceForRender: string) {
    const request = pendingVisualCaret;
    if (!request || request.from !== request.to) return;
    // The selection index was rebuilt for this render, so per-block lookups are
    // O(1) rather than a document-sized byte-to-UTF-16 walk per candidate.
    const candidates = [...host.querySelectorAll<HTMLElement>('[data-visual-editable="true"]')]
      .map((element) => {
        const mapId = element.dataset.mapId;
        const kind = element.dataset.mapKind;
        if (!mapId || !kind || mapId === EMPTY_VISUAL_MAP_ID) return null;
        const selection = mappedSourceSelectionIndex.byMapId.get(mapId);
        if (!selection || request.from < selection.from || request.from > selection.to) return null;
        return { element, kind, selection };
      })
      .filter((candidate): candidate is { element: HTMLElement; kind: string; selection: TextSelection } => candidate !== null)
      .sort((left, right) => (left.selection.to - left.selection.from) - (right.selection.to - right.selection.from));
    const target = candidates[0];
    if (target) {
      const projection = createVisibleTextSourceSelectionProjection(
        target.kind,
        sourceForRender.slice(target.selection.from, target.selection.to),
        target.element.textContent ?? '',
      );
      const visibleOffset = projection.sourceOffsetToVisible(request.from - target.selection.from);
      if (visibleOffset !== null && placeCaretAtVisibleOffset(target.element, visibleOffset)) pendingVisualCaret = null;
      return;
    }
    if (request.from === sourceForRender.length && /(?:\r\n|\r|\n)$/.test(sourceForRender)) {
      const empty = host.querySelector<HTMLElement>(`[data-map-id="${EMPTY_VISUAL_MAP_ID}"]`);
      if (empty && placeCaretAtVisibleOffset(empty, 0)) pendingVisualCaret = null;
    }
  }

  const renderedRootKinds = new Set([
    'heading', 'paragraph', 'blockquote', 'list', 'code_block', 'table',
    'thematic_break', 'details', 'alert', 'math', 'html_block',
    'html_layout_table',
  ]);

  /**
   * Initial document opens intentionally use one native render and do not
   * populate Rust's warm block cache. Reconstruct the equivalent immutable
   * fragment list from that already-mounted HTML so the first visual edit can
   * use the same guarded one-block commit as later edits.
   */
  function deriveMountedRenderedBlocks(
    htmlForRender: string,
    sourceMapForRender: SourceMap,
  ): RenderedBlock[] {
    // Chunk-wrapped (read-only, large) mounts have no one-to-one block roots.
    if (host.querySelector(':scope > [data-mount-chunk]')) return [];
    const fragments = splitTopLevelHtml(htmlForRender);
    const rootSpans = spansOfKinds(sourceMapForRender, (kind) => renderedRootKinds.has(kind))
      .sort((left, right) => left.sourceByteStart - right.sourceByteStart
        || left.sourceByteEnd - right.sourceByteEnd);
    if (!fragments) return [];
    const mountedRoots = [...host.children].filter((element): element is HTMLElement => element instanceof HTMLElement);
    if (fragments.length !== mountedRoots.length) return [];
    return fragments.flatMap((fragment, index) => {
      const root = mountedRoots[index];
      const mapId = root?.dataset.mapId
        ?? root?.querySelector<HTMLElement>('[data-map-id][data-map-kind]')?.dataset.mapId
        ?? rootSpans[index]?.mapId;
      return mapId ? [{ mapId, html: fragment }] : [];
    });
  }

  function incrementalEditingRoot(
    sourceForRender: string,
    sourceMapForRender: SourceMap,
    sourceRange: TextSelection | undefined,
  ): HTMLElement | null {
    if (!sourceRange) return null;
    const selections = sourceSelectionsForSpans(
      sourceForRender,
      sourceMapForRender,
      sourceMapForRender.sourceHash,
    );
    return [...host.querySelectorAll<HTMLElement>('[data-map-id][data-map-kind]')]
      .map((element) => {
        const kind = element.dataset.mapKind ?? '';
        if (!renderedRootKinds.has(kind)) return null;
        const mapId = element.dataset.mapId;
        if (!mapId) return null;
        const selection = selections.get(mapId);
        if (!selection || selection.from > sourceRange.from || selection.to < sourceRange.to) return null;
        return { element, selection };
      })
      .filter((candidate): candidate is { element: HTMLElement; selection: TextSelection } => candidate !== null)
      .sort((left, right) => {
        const leftLength = left.selection.to - left.selection.from;
        const rightLength = right.selection.to - right.selection.from;
        return leftLength - rightLength || left.selection.from - right.selection.from;
      })[0]?.element ?? null;
  }

  async function enhance(remoteImagesAllowed: boolean, version: number, sourceForRender: string, sourceMapForRender: SourceMap, editableForRender: boolean) {
    if (!host || !host.isConnected || version !== renderVersion) return;
    const renderHost = host;
    // Capture this token once. The parent may clear it as soon as this
    // enhancement has committed; later stages must continue using the
    // revision that was actually rendered rather than a newer visual edit.
    const incrementalMapIdForRender = incrementalCommitMapId;
    const incrementalSourceRangeForRender = incrementalCommitSourceRange;
    const finishEnhance = performanceSpan('rendered-pane.enhance', {
      sourceBytes: sourceForRender.length,
      mappedSpans: spanTableFor(sourceMapForRender).length,
      editable: editableForRender,
    });
    // A toolbar action or a source-aware visual patch may trigger a fresh
    // sanitized render while the rendered pane still owns the native
    // selection. Capture it against the last authoritative map before the
    // old DOM is torn down; the source patch result is preferred on restore
    // when the edit changed wrapper offsets.
    pendingVisualSelection = captureVisualSelection(host, lastEnhancedSource, lastEnhancedSourceMap);
    const commitSpan = performanceSpan('rendered-pane.dom-commit', {
      incremental: Boolean(incrementalCommitMapId),
    });
    const incrementalCommitted = Boolean(
      incrementalMapIdForRender
      && tryIncrementalBlockCommit(host, rendered, {
        mapId: incrementalMapIdForRender,
        sourceRange: incrementalSourceRangeForRender,
        source: sourceForRender,
        sourceMap: sourceMapForRender,
        previousSource: lastEnhancedSource,
        previousSourceMap: lastEnhancedSourceMap,
        renderedBlocks,
        previousRenderedBlocks: committedBlocks,
        attachSourceMapIds,
      }),
    );
    // Large mounts also decorate and index in time slices (see lib/cooperative.ts).
    let slicedPace: Pace | undefined;
    if (!incrementalCommitted) {
      teardown();
      // A different document replaces the old one outright: clear it so the new
      // document's first screenful appears progressively instead of being staged
      // off-DOM behind the previous document.
      const documentChanged = documentId !== lastMountedDocumentId;
      lastMountedDocumentId = documentId;
      if (documentChanged && !editableForRender) renderHost.replaceChildren();
      const mounted = await mountRenderedHtml(renderHost, {
        html: rendered,
        renderedBlocks,
        source: sourceForRender,
        sourceMap: sourceMapForRender,
        isCurrent: () => version === renderVersion && renderHost.isConnected,
        attachSourceMapIds,
        attachSourceMapIdsAsync,
        wrapChunks: !editableForRender,
        reveal: documentChanged && !editableForRender ? 'progressive' : 'auto',
      });
      if (!mounted || version !== renderVersion || host !== renderHost || !renderHost.isConnected) {
        if (version === renderVersion && incrementalMapIdForRender) {
          onIncrementalCommitConsumed(incrementalMapIdForRender);
        }
        if (version === renderVersion) mounting = false;
        finishEnhance();
        return;
      }
      if (mounted.strategy === 'chunked') {
        slicedPace = createPace();
        performanceCount('rendered-pane.chunked-mounts');
        performanceCount('rendered-pane.chunked-mount-yields', mounted.yieldedChunks);
      }
    } else {
      // The host-level event bridge and the existing block controllers stay
      // valid across a one-block replacement. Clear only transient observers
      // and selection paint; rebuilding every insertion zone and every block
      // editor here was the dominant cost of visual typing in long files.
      teardown(true);
    }
    // A render request owns its incremental token. Consume it after the DOM
    // commit so unrelated later renders do not repeatedly attempt a patch
    // against an old map and then pay for a full remount fallback.
    if (incrementalMapIdForRender) onIncrementalCommitConsumed(incrementalMapIdForRender);
    commitSpan();
    const incrementalRoot = incrementalCommitted && editableForRender
      ? incrementalEditingRoot(sourceForRender, sourceMapForRender, incrementalSourceRangeForRender)
      : null;
    const decorationRoot = incrementalCommitted ? incrementalRoot ?? host : host;
    const decorationSpan = performanceSpan('rendered-pane.decoration', {
      incremental: incrementalCommitted,
    });
    // Derived before decoration: fence chrome wraps top-level <pre> roots, and
    // the fragment/root correspondence is proven against the pristine mount.
    committedBlocks = renderedBlocks.length
      ? renderedBlocks
      : deriveMountedRenderedBlocks(rendered, sourceMapForRender);
    if (slicedPace) {
      const isCurrentRender = () => version === renderVersion && host === renderHost && renderHost.isConnected;
      await decorateRenderedRootAsync(decorationRoot, sourceMapForRender, editable, onRevealSource, slicedPace, isCurrentRender);
      const indexed = isCurrentRender()
        && await rebuildMappedElementIndexAsync(sourceForRender, sourceMapForRender, slicedPace, isCurrentRender);
      if (!indexed) {
        if (version === renderVersion) mounting = false;
        finishEnhance();
        return;
      }
    } else {
      decorateRenderedRoot(decorationRoot, sourceMapForRender, editable, onRevealSource);
      rebuildMappedElementIndex(sourceForRender, sourceMapForRender);
    }
    const richContentContext: RichContentContext = {
      host,
      profile,
      isCurrentRender: () => version === renderVersion && host === renderHost && renderHost.isConnected,
      getExternalSourceSelection: () => externalSourceSelection,
      rebuildMappedElementIndex: () => {
        if (version === renderVersion) rebuildMappedElementIndex(sourceForRender, sourceMapForRender);
      },
      applyMapHighlights: () => {
        if (version === renderVersion) {
          applyMapHighlights(highlightedMapIds, activeMapIds, hoveredMapIds, selectedMapIds, true);
        }
      },
      applyExternalSourceSelection: (selection) => {
        if (version === renderVersion) applyExternalSourceSelection(selection);
      },
      refreshBlockHandles: () => {
        if (version === renderVersion) rebuildBlockHandles?.();
      },
      onOpenMedia,
    };
    if (editableForRender) {
      if (incrementalCommitted) {
        const updated = blockHandleUpdate?.(sourceMapForRender) ?? false;
        if (!updated) {
          clearBlockHandles();
          decorateBlockHandles(sourceMapForRender);
        } else {
          // Keep rich-media refreshes on the current source-map revision even
          // when the existing chrome was updated in place.
          rebuildBlockHandles = () => {
            clearBlockHandles();
            decorateBlockHandles(sourceMapForRender);
          };
        }
      } else decorateBlockHandles(sourceMapForRender);
    }
    decorationSpan();
    const insertionSpan = performanceSpan('rendered-pane.insertion-zones', {
      incremental: incrementalCommitted,
    });
    if (editableForRender) {
      if (incrementalCommitted) {
        insertionZoneController?.update(sourceForRender, sourceMapForRender);
      } else {
        insertionZoneController = decorateBlockInsertionZones(host, sourceForRender, sourceMapForRender, {
          onVisualDraftEdit: applyVisualDraftEdit,
          onVisualDraftCommit,
          onOpenSlashMenu: (element, query, sourceSelection) => {
            openSlashMenu(element, EMPTY_VISUAL_MAP_ID, query, '', sourceSelection);
          },
          onCloseSlashMenu: (element) => {
            if (slashTargetElement === element) closeSlashMenu();
          },
          onSlashNavigation: (element, delta) => {
            if (!slashOpen || slashTargetElement !== element) return false;
            slashBridge.navigate(delta === 1 ? 1 : -1);
            return true;
          },
          onSlashChoose: (element) => {
            if (!slashOpen || slashTargetElement !== element) return false;
            chooseSlashCommand();
            return true;
          },
          onSlashCancel: (element) => {
            if (!slashOpen || slashTargetElement !== element) return false;
            cancelSlashMenu();
            return true;
          },
        });
      }
    }
    insertionSpan();
    if (version !== renderVersion) {
      finishEnhance();
      return;
    }
    if (editableForRender) {
      const editingSpan = performanceSpan('rendered-pane.block-editing', {
        incremental: incrementalCommitted,
      });
      const needsTrailingVisualInsertion = pendingVisualCaret?.from === sourceForRender.length
        && pendingVisualCaret?.to === sourceForRender.length
        && /(?:\r\n|\r|\n)$/.test(sourceForRender);
      if (sourceForRender.length === 0 || needsTrailingVisualInsertion) visualBlocks.markEmpty(sourceForRender.length);
      else {
        // Attribute stamping only: listeners are delegated on the host and
        // per-block draft state is created on first interaction.
        visualBlocks.mark(incrementalRoot ?? host, sourceForRender);
        if (!incrementalCommitted) {
          enableDetailsSummaryEditing(host, sourceForRender, sourceMapForRender, onDetailsSummaryEdit, onVisualDraftEdit ? applyVisualDraftEdit : undefined, onVisualDraftCommit);
        }
        enableFencedCodeEditing(incrementalRoot ?? host, sourceForRender, sourceMapForRender, {
          onBlockEdit,
          onVisualDraftEdit: applyVisualDraftEdit,
          onVisualDraftCommit,
          onVisualEditRejected,
        });
      }
      updateMountedSpellcheck();
      restorePendingVisualCaret(sourceForRender);
      if (!pendingVisualCaret) {
        restoreVisualSelection(
          host,
          sourceForRender,
          sourceMapForRender,
          pendingVisualSelection,
          externalSourceSelection,
        );
      }
      editingSpan();
    }
    onMapReady();
    if (version === renderVersion) mounting = false;
    // Heading ids, lazy images/video/embeds, copy buttons and diagram upgrades
    // share one DOM query; links are handled by the delegated host listener.
    const attachmentRender = {
      host,
      isCurrent: () => version === renderVersion && host === renderHost,
      remoteImagesAllowed,
      profile,
      headingSlugs,
      richContent: richContentContext,
    };
    if (slicedPace) {
      await attachments.enhanceAsync(attachmentRender, slicedPace, attachmentRender.isCurrent);
      if (!attachmentRender.isCurrent()) {
        finishEnhance();
        return;
      }
    } else attachments.enhance(attachmentRender);
    onRendered(host);
    // Math enhancement is optional and can load a large KaTeX chunk. The
    // source map, selection mirror, and ordinary Markdown should become
    // interactive immediately; the guarded math task upgrades its nodes when
    // the optional renderer is ready.
    void renderMathPreview(richContentContext);
    if (version !== renderVersion) return;
    applyMapHighlights(highlightedMapIds, activeMapIds, hoveredMapIds, selectedMapIds, true);
    applyExternalSourceSelection(externalSourceSelection);
    lastEnhancedSource = sourceForRender;
    lastEnhancedSourceMap = sourceMapForRender;
    pendingVisualSelection = null;
    finishEnhance();
  }
</script>

<div class="markdown-view-shell" bind:this={shell}>
  <article class="markdown-view" class:read-only-large={readOnlyLargeDocument} bind:this={host} aria-label="Rendered Markdown" aria-busy={slowBusy} inert={slowBusy}></article>
  {#if slowBusy}
    <div class="rendered-mount-status" role="status" aria-live="polite">
      <span class="rendered-mount-spinner" aria-hidden="true"></span>
      Updating preview…
    </div>
  {/if}
  {#if slashOpen}
    <div id="markdown-slash-menu" class="slash-menu" bind:this={slashMenu} role="listbox" aria-label="Markdown slash commands">
      <div class="slash-menu-query">/{slashQuery || 'commands'}</div>
      {#if filteredSlashCommands.length}
        {#each filteredSlashCommands as command, index (command.id)}
          <button
            type="button"
            role="option"
            id={`slash-command-${command.id}`}
            aria-selected={index === slashIndex}
            class:active={index === slashIndex}
            onpointerdown={(event) => event.preventDefault()}
            onclick={() => chooseSlashCommand(command.id)}
          ><strong>{command.label}</strong><span>{command.description}</span></button>
        {/each}
      {:else}
        <p class="slash-menu-empty">No matching commands</p>
      {/if}
    </div>
  {/if}
</div>
