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
  import {
    sourceCaretForVisualText,
    sourceSelectionForVisualText,
    wrapTextSelection,
  } from '../lib/markdown-view-dom';
  import type { FormatAction, TextSelection } from '../lib/formatting';
  import { decorateRenderedRoot, decorateRenderedRootAsync } from '../lib/markdown-view-decoration';
  import { mountRenderedHtml, shouldChunkRenderedHtml, splitTopLevelHtml } from '../lib/large-document-mount';
  import { renderMathPreview, type RichContentContext } from '../lib/markdown-view-rich-content';
  import { createAttachmentController } from '../lib/markdown-view-attachments';
  import { createRenderedSelectionBridge } from '../lib/markdown-view-rendered-selection';
  import type { MediaPreview } from '../lib/media-preview';
  import { MediaAssetCache } from '../lib/media-asset-cache';
  import { performanceCount, performanceSpan } from '../lib/performance';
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
    spellcheckLocale?: string;
    documentId?: string;
    headingSlugs?: string[];
    allowRemoteImages?: boolean;
    /** The source/map pair is being rendered; the previous DOM stays readable. */
    rendering?: boolean;
    highlightedMapIds?: string[];
    activeMapIds?: string[];
    hoveredMapIds?: string[];
    selectedMapIds?: string[];
    externalSourceSelection?: TextSelection | null;

    sourceSelectionActive?: boolean;
    onMapReady?: () => void;
    onMapHover?: (mapId: string | null) => void;
    onMapSelect?: (mapId: string | null, sourceSelection?: TextSelection) => void;
    onRevealSource?: (mapId: string) => void;
    onOpenLink?: (target: string) => void;
    onOpenMedia?: (media: MediaPreview) => void;
    /** The article was (re)mounted and enhanced: the reader runtime attaches here. */
    onProblem?: (message: string) => void;
    onRendered?: (host: HTMLElement) => void;
  }

  let {
    html = '',
    source = '',
    renderedSource = '',
    sourceMap = EMPTY_SOURCE_MAP,
    renderedBlocks = NO_BLOCKS,
    profile = 'github',
    spellcheckLocale = 'en-US',
    documentId = '',
    headingSlugs = NO_STRINGS,
    allowRemoteImages = true,
    rendering = false,
    highlightedMapIds = NO_STRINGS,
    activeMapIds = NO_STRINGS,
    hoveredMapIds = NO_STRINGS,
    selectedMapIds = NO_STRINGS,
    externalSourceSelection = null,
    sourceSelectionActive = false,
    onMapReady = () => undefined,
    onMapHover = () => undefined,
    onMapSelect = () => undefined,
    onRevealSource = () => undefined,
    onOpenLink = () => undefined,
    onOpenMedia = () => undefined,
    onProblem = () => undefined,
    onRendered = () => undefined,
  }: Props = $props();

  let lastMountedDocumentId: string | undefined;

  // Element refs are bound once at mount; they are `$state` so the effects
  // below wake when they arrive, and typed non-null because every consumer
  // guards on `host`/`shell` being connected before use.
  let host = $state<HTMLElement>(undefined as unknown as HTMLElement);
  let shell = $state<HTMLElement>(undefined as unknown as HTMLElement);
  let rendered = '';
  let renderVersion = 0;
  let mounting = $state(false);
  let slowBusy = $state(false);
  let busy = $derived(rendering || mounting);
  let readOnlyLargeDocument = $derived(shouldChunkRenderedHtml(html, renderedBlocks));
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

  // ------------------------------------------------------------------ controllers

  const attachments = createAttachmentController({
    documentId: () => documentId,
    allowRemoteMedia: () => allowRemoteImages,
    onOpenMedia: (media) => onOpenMedia(media),
    onOpenLink: (target) => onOpenLink(target),
    onRejected: (message) => onProblem(message),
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
    scheduleMapTooltip: (target, immediate) => scheduleMapTooltip(target, immediate),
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
    const remoteAllowed = allowRemoteImages;
    const sourceForRender = renderedSource || source;
    if (!currentHost || currentMap.version !== 1 || !currentMap.sourceHash) return;
    if (currentHtml === lastEnhancedHtml
      && currentMap.sourceHash === lastEnhancedSourceHash
      && remoteAllowed === lastEnhancedRemoteImages) return;
    // Rust already runs Ammonia on this HTML before it reaches the webview.
    // Re-sanitizing the full document on every render was a major typing cost.
    rendered = currentHtml;
    lastEnhancedHtml = currentHtml;
    lastEnhancedSourceHash = currentMap.sourceHash;
    lastEnhancedRemoteImages = remoteAllowed;
    const nextVersion = renderVersion + 1;
    renderVersion = nextVersion;
    mounting = true;
    queueMicrotask(() => void enhance(remoteAllowed, nextVersion, sourceForRender, currentMap));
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

  $effect(() => { host?.setAttribute('lang', spellcheckLocale || 'en-US'); });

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

  function teardown() {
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
    hideMapTooltip();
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


  async function enhance(remoteImagesAllowed: boolean, version: number, sourceForRender: string, sourceMapForRender: SourceMap) {
    if (!host || !host.isConnected || version !== renderVersion) return;
    const renderHost = host;
    const finishEnhance = performanceSpan('rendered-pane.enhance', {
      sourceBytes: sourceForRender.length,
      mappedSpans: spanTableFor(sourceMapForRender).length,
  
    });
    const commitSpan = performanceSpan('rendered-pane.dom-commit', {});
    // Large mounts also decorate and index in time slices (see lib/cooperative.ts).
    let slicedPace: Pace | undefined;
    teardown();
    // A different document replaces the old one outright: clear it so the new
    // document's first screenful appears progressively instead of being staged
    // off-DOM behind the previous document.
    const documentChanged = documentId !== lastMountedDocumentId;
    lastMountedDocumentId = documentId;
    if (documentChanged) renderHost.replaceChildren();
    const mounted = await mountRenderedHtml(renderHost, {
      html: rendered,
      renderedBlocks,
      source: sourceForRender,
      sourceMap: sourceMapForRender,
      isCurrent: () => version === renderVersion && renderHost.isConnected,
      attachSourceMapIds,
      attachSourceMapIdsAsync,
      wrapChunks: true,
      reveal: documentChanged ? 'progressive' : 'auto',
    });
    if (!mounted || version !== renderVersion || host !== renderHost || !renderHost.isConnected) {
      if (version === renderVersion) mounting = false;
      finishEnhance();
      return;
    }
    if (mounted.strategy === 'chunked') {
      slicedPace = createPace();
      performanceCount('rendered-pane.chunked-mounts');
      performanceCount('rendered-pane.chunked-mount-yields', mounted.yieldedChunks);
    }
    commitSpan();
    const decorationSpan = performanceSpan('rendered-pane.decoration', {});
    if (slicedPace) {
      const isCurrentRender = () => version === renderVersion && host === renderHost && renderHost.isConnected;
      await decorateRenderedRootAsync(host, sourceMapForRender, onRevealSource, slicedPace, isCurrentRender);
      const indexed = isCurrentRender()
        && await rebuildMappedElementIndexAsync(sourceForRender, sourceMapForRender, slicedPace, isCurrentRender);
      if (!indexed) {
        if (version === renderVersion) mounting = false;
        finishEnhance();
        return;
      }
    } else {
      decorateRenderedRoot(host, sourceMapForRender, onRevealSource);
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
      onOpenMedia,
    };
    decorationSpan();
    if (version !== renderVersion) {
      finishEnhance();
      return;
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
</div>
