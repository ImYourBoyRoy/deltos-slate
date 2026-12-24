/**
 * Rendered-pane pointer, focus and selection bridge.
 *
 * Everything the article host needs to translate native pointer/selection
 * activity into mapped-block hover and selection callbacks lives here, behind
 * one delegated listener set. The component supplies live state through the
 * context so a stale closure can never observe an old render.
 */
import { performanceCount } from './performance';
import { mappedHtmlElementDescriptors, normalizeMarkupAttribute } from './html-sub-spans';
import {
  isBlockSelectionKind,
  isExactObjectSelectionKind,
  resolveMappedSourceSelection,
} from './block-selection';
import { sourceSelectionForVisualText, textOffsetWithin } from './markdown-view-dom';
import { tinyPlaceholder } from './markdown-view-decoration';
import type { SourceSelectionIndex } from './source-selection-index';
import type { VisibleTextSourceSelectionProjection } from './source-map';
import type { MediaPreview } from './media-preview';
import type { TextSelection } from './formatting';
import type { SourceMap } from './types';

/** How long after a pointer/key/touch in the pane a collapsed caret still counts as the user's. */
const COLLAPSED_CARET_INTERACTION_MS = 1500;

export interface RenderedSelectionContext {
  selectionIndex(): SourceSelectionIndex;
  /** `renderedSource || source`: the source that produced the mounted DOM. */
  committedSource(): string;
  liveSource(): string;
  sourceMap(): SourceMap;
  projectionFor(
    element: HTMLElement,
    kind: string,
    markdown: string,
    visibleText: string,
  ): VisibleTextSourceSelectionProjection;
  onMapHover(mapId: string | null): void;
  onMapSelect(mapId: string | null, sourceSelection?: TextSelection): void;
  onOpenMedia(media: MediaPreview): void;
  positionSourceReveal(target: HTMLElement | null): void;
  positionTableToolbar(target: HTMLElement | null): void;
  scheduleMapTooltip(target: HTMLElement | null, immediate?: boolean): void;
  activateVisualSpellcheck(element: HTMLElement): void;
}

export interface RenderedSelectionBridge {
  /** Attach host and document listeners. Returns the matching detach. */
  attach(host: HTMLElement): () => void;
  /** Forget transient pointer/selection memory (host content was replaced). */
  reset(): void;
}

interface VisualSelectionSnapshot {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
  fallbackMapId: string | null;
}

export function createRenderedSelectionBridge(context: RenderedSelectionContext): RenderedSelectionBridge {
  let lastPointerMapId: string | null = null;
  let lastVisualSelectionSnapshot: VisualSelectionSnapshot | null = null;
  let suppressSelectionChangeUntil = 0;
  /** Last time the user touched, clicked or typed in the rendered pane (see the collapsed-caret guard). */
  let lastHostInteraction = Number.NEGATIVE_INFINITY;
  let pendingVisualSelectionTarget: EventTarget | null = null;
  let visualSelectionSchedule: (() => void) | undefined;

  return {
    attach(host) {
      const mapTarget = (target: EventTarget | null): HTMLElement | null => {
        if (!(target instanceof Element)) return null;
        const mapped = target.closest<HTMLElement>('[data-map-id]');
        return mapped?.classList.contains('source-reveal') ? null : mapped;
      };
      const mappedElementForNode = (node: Node | null): HTMLElement | null => {
        const element = node instanceof Element ? node : node?.parentElement;
        if (!element) return null;
        const mapped = element.closest<HTMLElement>('[data-map-id]');
        return mapped?.classList.contains('source-reveal') ? null : mapped;
      };
      const sourceRevealTarget = (target: EventTarget | null): HTMLButtonElement | null => {
        return target instanceof Element ? target.closest<HTMLButtonElement>('.source-reveal, .fence-source-button, .copy-code, .media-preview-trigger') : null;
      };
      const handlePointerOver = (event: PointerEvent) => {
        if (sourceRevealTarget(event.target)) {
          context.scheduleMapTooltip(null);
          return;
        }
        if (event.target instanceof Element && event.target.closest('.table-toolbar')) return;
        const target = mapTarget(event.target);
        const nextMapId = target?.dataset.mapId ?? null;
        if (nextMapId === lastPointerMapId) return;
        lastPointerMapId = nextMapId;
        context.onMapHover(target?.dataset.mapId ?? null);
        context.positionSourceReveal(target);
        context.positionTableToolbar(target);
        context.scheduleMapTooltip(target);
      };
      const handlePointerOut = (event: PointerEvent) => {
        const next = mapTarget(event.relatedTarget);
        const current = mapTarget(event.target);
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.table-toolbar')) return;
        if (sourceRevealTarget(event.relatedTarget)?.dataset.mapId === current?.dataset.mapId) return;
        if (next?.dataset.mapId === current?.dataset.mapId) return;
        const nextMapId = next?.dataset.mapId ?? null;
        if (nextMapId === lastPointerMapId) return;
        lastPointerMapId = nextMapId;
        context.onMapHover(next?.dataset.mapId ?? null);
        context.positionSourceReveal(next);
        context.positionTableToolbar(next);
        context.scheduleMapTooltip(next);
      };
      const handleFocusIn = (event: FocusEvent) => {
        if (event.target instanceof HTMLElement && event.target.isContentEditable) {
          context.activateVisualSpellcheck(event.target);
        }
        const target = mapTarget(event.target);
        if (target) {
          context.positionTableToolbar(target);
          context.scheduleMapTooltip(target, true);
        }
      };
      const handleFocusOut = (event: FocusEvent) => {
        const next = mapTarget(event.relatedTarget);
        const current = mapTarget(event.target);
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.table-toolbar')) return;
        if (next?.dataset.mapId === current?.dataset.mapId) return;
        context.positionTableToolbar(next);
        context.scheduleMapTooltip(next, true);
      };
      type PointerGesture = {
        pointerId: number;
        startX: number;
        startY: number;
        moved: boolean;
      };
      let pointerGesture: PointerGesture | undefined;
      let blockHandlePointerId: number | undefined;
      let suppressClickAfterPointerDrag = false;
      const pointerMoveThreshold = 4;
      const handleBlockHandlePointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || event.isPrimary === false
          || !(event.target instanceof Element)
          || !event.target.closest('.block-drag-handle')) return;
        // A grip drag belongs to block movement, not the rendered-text selection
        // bridge. Remember it in capture phase because the button stops bubbling.
        blockHandlePointerId = event.pointerId;
        suppressClickAfterPointerDrag = false;
      };
      const handlePointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || event.isPrimary === false) return;
        if (event.target instanceof Element && event.target.closest('.block-handle')) return;
        // A new pointer gesture owns the next click. This also clears the
        // suppression left by a drag whose platform WebView did not emit the
        // customary post-drag click.
        suppressClickAfterPointerDrag = false;
        pointerGesture = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
        };
      };
      const handlePointerMove = (event: PointerEvent) => {
        if (blockHandlePointerId === event.pointerId) return;
        if (!pointerGesture || event.pointerId !== pointerGesture.pointerId) return;
        if (pointerGesture.moved) return;
        pointerGesture.moved = Math.hypot(
          event.clientX - pointerGesture.startX,
          event.clientY - pointerGesture.startY,
        ) >= pointerMoveThreshold;
      };
      const ownerForTextSelection = (element: HTMLElement | null): HTMLElement | null => {
        let current = element;
        while (current && current !== host) {
          if (textOwnerKinds.has(current.dataset.mapKind ?? '')) return current;
          current = current.parentElement;
        }
        return null;
      };
      const textOwnerKinds = new Set(['heading', 'paragraph', 'list_item', 'task_item', 'table_cell', 'details_summary', 'list', 'blockquote', 'alert']);
      const exactInlineKinds = new Set(['link', 'image', 'html_link', 'html_image', 'html_video', 'html_iframe']);
      const ancestorMappedKind = (element: HTMLElement | null, kinds: Set<string>): HTMLElement | null => {
        let current = element;
        while (current && current !== host) {
          if (kinds.has(current.dataset.mapKind ?? '')) return current;
          current = current.parentElement;
        }
        return null;
      };
      const sourceBoundaryForEndpoint = (
        mappedElement: HTMLElement | null,
        textOwner: HTMLElement | null,
        node: Node | null,
        offset: number,
        useEndBoundary: boolean,
      ): number | null => {
        const owner = textOwner ?? mappedElement;
        const mapId = owner?.dataset.mapId ?? mappedElement?.dataset.mapId;
        if (!mapId) return null;
        const block = context.selectionIndex().byMapId.get(mapId);
        if (!block) return null;
        if (textOwner && node) {
          const visibleOffset = textOffsetWithin(textOwner, node, offset);
          if (visibleOffset !== null) {
            const blockMarkdown = context.committedSource().slice(block.from, block.to);
            // Plain rendered paragraphs have an exact one-to-one text mapping.
            // Resolve that common case without invoking the richer Markdown
            // projection, while keeping formatted/ambiguous blocks fail-closed.
            if (blockMarkdown === textOwner.textContent) return block.from + visibleOffset;
            const projection = context.projectionFor(
              textOwner,
              textOwner.dataset.mapKind ?? '',
              blockMarkdown,
              textOwner.textContent ?? '',
            );
            const sourceOffset = projection.visibleOffsetToSource(visibleOffset);
            if (sourceOffset !== null) return block.from + sourceOffset;
          }
        }
        // Images, diagrams, and generated chrome have no reliable character
        // projection. Select their complete mapped source span instead of
        // inventing a caret inside the object.
        return useEndBoundary ? block.to : block.from;
      };
      const mappedObjectTarget = (element: HTMLElement): HTMLElement | null => {
        let mapped = mapTarget(element);
        const tag = element.tagName.toLowerCase();
        if (!['img', 'video', 'iframe'].includes(tag)) return mapped;
        if (!element.dataset.mapId) {
          const sourceValue = normalizeMarkupAttribute(element.dataset.source ?? element.dataset.mediaSrc ?? element.getAttribute('src') ?? '');
          const span = [...context.selectionIndex().spansByMapId.values()]
            .find((candidate) => ['html_image', 'html_video', 'html_iframe'].includes(candidate.kind)
              && typeof candidate.attrs.src === 'string'
              && normalizeMarkupAttribute(candidate.attrs.src) === sourceValue);
          if (span) {
            element.dataset.mapId = span.mapId;
            element.dataset.mapKind = span.kind;
          } else {
            const descriptor = mappedHtmlElementDescriptors(context.liveSource(), context.sourceMap())
              .find((entry) => entry.tag === tag && entry.value === sourceValue);
            if (descriptor) {
              element.dataset.mapId = descriptor.mapId;
              element.dataset.mapKind = descriptor.kind;
            }
          }
        }
        mapped = element.dataset.mapId ? element : mapped;
        return mapped;
      };
      const selectMappedObject = (element: HTMLElement): boolean => {
        const mapped = mappedObjectTarget(element);
        const kind = mapped?.dataset.mapKind ?? '';
        if (!mapped || !exactInlineKinds.has(kind)) return false;
        const mapId = mapped.dataset.mapId ?? null;
        const mappedSelection = mapId
          ? context.selectionIndex().byMapId.get(mapId) ?? null
          : null;
        if (!mapId || !mappedSelection) return false;
        suppressSelectionChangeUntil = performance.now() + 400;
        lastVisualSelectionSnapshot = {
          anchorNode: window.getSelection()?.anchorNode ?? null,
          anchorOffset: window.getSelection()?.anchorOffset ?? 0,
          focusNode: window.getSelection()?.focusNode ?? null,
          focusOffset: window.getSelection()?.focusOffset ?? 0,
          fallbackMapId: mapId,
        };
        context.onMapSelect(mapId, mappedSelection);
        return true;
      };
      const selectMappedBlock = (element: HTMLElement): boolean => {
        const mapped = mapTarget(element);
        if (!mapped) return false;
        const block = isBlockSelectionKind(mapped.dataset.mapKind)
          ? mapped
          : ownerForTextSelection(mapped);
        const kind = block?.dataset.mapKind ?? '';
        const mapId = block?.dataset.mapId ?? null;
        if (!block || !mapId || !isBlockSelectionKind(kind)) return false;
        const selection = window.getSelection();
        // Preserve intentional partial text drags inside the same block.
        if (selection && !selection.isCollapsed && selection.rangeCount
          && block.contains(selection.anchorNode)
          && block.contains(selection.focusNode)) {
          const range = selection.getRangeAt(0);
          const visibleStart = textOffsetWithin(block, range.startContainer, range.startOffset);
          const visibleEnd = textOffsetWithin(block, range.endContainer, range.endOffset);
          const visibleLength = block.textContent?.length ?? 0;
          if (!(visibleStart === 0 && visibleEnd === visibleLength && visibleLength > 0)) {
            return false;
          }
        }
        const mappedSelection = context.selectionIndex().byMapId.get(mapId) ?? null;
        if (!mappedSelection) return false;
        suppressSelectionChangeUntil = performance.now() + 400;
        lastVisualSelectionSnapshot = {
          anchorNode: selection?.anchorNode ?? null,
          anchorOffset: selection?.anchorOffset ?? 0,
          focusNode: selection?.focusNode ?? null,
          focusOffset: selection?.focusOffset ?? 0,
          fallbackMapId: mapId,
        };
        context.onMapSelect(mapId, mappedSelection);
        return true;
      };
      const syncVisualSelection = (fallbackTarget: EventTarget | null = null) => {
        performanceCount('rendered-selection.sync-requested');
        const selection = window.getSelection();
        const fallbackElement = fallbackTarget instanceof Element && host.contains(fallbackTarget)
          ? fallbackTarget as HTMLElement
          : null;
        const fallbackMapped = fallbackElement ? mappedObjectTarget(fallbackElement) : null;
        const fallbackKind = fallbackMapped?.dataset.mapKind ?? '';
        if (fallbackMapped && exactInlineKinds.has(fallbackKind)) {
          if (selectMappedObject(fallbackElement!)) return;
        }
        const anchor = mappedElementForNode(selection?.anchorNode ?? null);
        const focus = mappedElementForNode(selection?.focusNode ?? null);
        const realRenderedTextSelection = Boolean(
          selection
          && !selection.isCollapsed
          && selection.rangeCount
          && selection.anchorNode
          && selection.focusNode
          && host.contains(selection.anchorNode)
          && host.contains(selection.focusNode),
        );
        // Object clicks can emit a late collapsed selectionchange. Suppress that
        // transient event, but never let the guard swallow a real text range the
        // user has just dragged in the rendered pane.
        if (!fallbackElement && performance.now() < suppressSelectionChangeUntil && !realRenderedTextSelection) return;
        // `selectionchange` is document-wide. Ignore changes originating in
        // CodeMirror, the ribbon, dialogs, or browser chrome before doing any
        // source-map projection work for this rendered pane.
        if (!fallbackElement && !anchor && !focus) return;
        // A collapsed caret nobody asked for (WebView drops one at the end of the document when a
        // dialog closes or focus is lost) must not select a block or scroll the reader to it. Real
        // caret placement always follows a pointer, key or focus event inside this pane.
        if (!fallbackElement && selection?.isCollapsed
          && performance.now() - lastHostInteraction > COLLAPSED_CARET_INTERACTION_MS
          && !(document.activeElement && host.contains(document.activeElement))) return;
        if ((anchor && !host.contains(anchor)) || (focus && !host.contains(focus))) return;
        if (!selection || !selection.rangeCount) {
          if (!fallbackElement) return;
        }
        const nextVisualSelectionSnapshot = {
          anchorNode: selection?.anchorNode ?? null,
          anchorOffset: selection?.anchorOffset ?? 0,
          focusNode: selection?.focusNode ?? null,
          focusOffset: selection?.focusOffset ?? 0,
          fallbackMapId: fallbackElement?.dataset.mapId ?? null,
        };
        const previousVisualSelection = lastVisualSelectionSnapshot;
        if (previousVisualSelection
          && previousVisualSelection.anchorNode === nextVisualSelectionSnapshot.anchorNode
          && previousVisualSelection.anchorOffset === nextVisualSelectionSnapshot.anchorOffset
          && previousVisualSelection.focusNode === nextVisualSelectionSnapshot.focusNode
          && previousVisualSelection.focusOffset === nextVisualSelectionSnapshot.focusOffset
          && previousVisualSelection.fallbackMapId === nextVisualSelectionSnapshot.fallbackMapId) return;
        lastVisualSelectionSnapshot = nextVisualSelectionSnapshot;
        const mappedAnchor = mapTarget(anchor ?? fallbackElement);
        const mappedFocus = mapTarget(focus ?? fallbackElement);
        const anchorOwner = ownerForTextSelection(mappedAnchor);
        const focusOwner = ownerForTextSelection(mappedFocus);
        const selectionIsCrossOwner = Boolean(
          selection && !selection.isCollapsed && mappedAnchor && mappedFocus
          && mappedAnchor.dataset.mapId !== mappedFocus.dataset.mapId
          && !(anchorOwner && focusOwner && anchorOwner.dataset.mapId === focusOwner.dataset.mapId),
        );
        if (selectionIsCrossOwner && selection?.rangeCount) {
          const range = selection.getRangeAt(0);
          // Range boundaries are normalized to document order, even when the
          // user dragged backwards. Resolve the mapped elements from the range
          // endpoints rather than pairing start coordinates with the selection
          // anchor (which would reverse the source patch for backwards drags).
          const rangeStartMapped = mappedElementForNode(range.startContainer);
          const rangeEndMapped = mappedElementForNode(range.endContainer);
          const rangeStartOwner = ownerForTextSelection(rangeStartMapped);
          const rangeEndOwner = ownerForTextSelection(rangeEndMapped);
          const sharedContainer = (() => {
            const containerKinds = new Set(['list', 'blockquote', 'alert']);
            const startContainer = ancestorMappedKind(rangeStartOwner ?? rangeStartMapped, containerKinds);
            const endContainer = ancestorMappedKind(rangeEndOwner ?? rangeEndMapped, containerKinds);
            return startContainer && startContainer === endContainer ? startContainer : null;
          })();
          if (sharedContainer?.dataset.mapId) {
            const containerSelection = context.selectionIndex().byMapId.get(sharedContainer.dataset.mapId) ?? null;
            if (containerSelection) {
              performanceCount('rendered-selection.shared-container');
              context.onMapSelect(sharedContainer.dataset.mapId, containerSelection);
              return;
            }
          }
          const sourceStart = sourceBoundaryForEndpoint(
            rangeStartMapped,
            rangeStartOwner,
            range.startContainer,
            range.startOffset,
            false,
          );
          const sourceEnd = sourceBoundaryForEndpoint(
            rangeEndMapped,
            rangeEndOwner,
            range.endContainer,
            range.endOffset,
            true,
          );
          if (sourceStart !== null && sourceEnd !== null && sourceStart < sourceEnd) {
            performanceCount('rendered-selection.cross-owner');
            const startMapId = context.selectionIndex().visualEntries.find((entry) =>
              entry.selection.from <= sourceStart && entry.selection.to > sourceStart)?.mapId
              ?? rangeStartMapped?.dataset.mapId
              ?? null;
            context.onMapSelect(startMapId, { from: sourceStart, to: sourceEnd });
            return;
          }
        }
        const selectionElement = mappedAnchor && mappedFocus && mappedAnchor === mappedFocus
          ? mappedAnchor
          : anchorOwner && focusOwner && anchorOwner.dataset.mapId === focusOwner.dataset.mapId
            ? anchorOwner
            : null;
        const blockOwner = selectionElement
          ? (isBlockSelectionKind(selectionElement.dataset.mapKind)
            ? selectionElement
            : ownerForTextSelection(selectionElement) ?? selectionElement)
          : null;
        const selectionElementBlock = blockOwner
          ? context.selectionIndex().byMapId.get(blockOwner.dataset.mapId ?? '') ?? null
          : null;
        const selectionProjection = blockOwner && selectionElementBlock
          ? context.projectionFor(
            blockOwner,
            blockOwner.dataset.mapKind ?? '',
            context.committedSource().slice(selectionElementBlock.from, selectionElementBlock.to),
            blockOwner.textContent ?? '',
          )
          : undefined;
        const sourceSelection = blockOwner && selection
          ? sourceSelectionForVisualText(
            blockOwner,
            selection,
            context.committedSource(),
            context.sourceMap(),
            selectionElementBlock,
            selectionProjection,
          )
          : null;
        const selectedMapId = blockOwner?.dataset.mapId
          ?? selectionElement?.dataset.mapId
          ?? mappedAnchor?.dataset.mapId
          ?? null;
        const mappedSelection = selectedMapId
          ? context.selectionIndex().byMapId.get(selectedMapId) ?? null
          : null;
        const selectedKind = blockOwner?.dataset.mapKind
          ?? selectionElement?.dataset.mapKind
          ?? mappedAnchor?.dataset.mapKind
          ?? '';
        let outgoingSelection = resolveMappedSourceSelection(selectedKind, mappedSelection, sourceSelection);
        // Selecting every visible character in a heading/list item must still
        // own the structural markers (`# `, `- `) that never appear in the DOM.
        if (mappedSelection && blockOwner && selection && !selection.isCollapsed && selection.rangeCount) {
          const range = selection.getRangeAt(0);
          const visibleStart = textOffsetWithin(blockOwner, range.startContainer, range.startOffset);
          const visibleEnd = textOffsetWithin(blockOwner, range.endContainer, range.endOffset);
          const visibleLength = blockOwner.textContent?.length ?? 0;
          if (visibleStart === 0 && visibleEnd === visibleLength && visibleLength > 0) {
            outgoingSelection = mappedSelection;
          }
        }
        if (mappedSelection && (selection?.isCollapsed || isExactObjectSelectionKind(selectedKind))) {
          outgoingSelection = mappedSelection;
        }
        context.onMapSelect(selectedMapId, outgoingSelection);
        performanceCount('rendered-selection.committed');
      };
      const previewImageTarget = (target: EventTarget | null): HTMLImageElement | null => {
        if (!(target instanceof Element)) return null;
        const image = target.closest<HTMLImageElement>('img[data-previewable-media="image"]');
        return image?.dataset.previewableMedia === 'image' ? image : null;
      };
      const openImagePreview = (image: HTMLImageElement) => {
        const source = image.currentSrc || image.src;
        if (!source || source === tinyPlaceholder()) return;
        context.onOpenMedia({
          kind: 'image',
          src: source,
          alt: image.alt || 'Image preview',
          title: image.dataset.source ? `Image · ${image.dataset.source}` : 'Image preview',
        });
      };
      const handleMediaClick = (event: MouseEvent) => {
        const image = previewImageTarget(event.target);
        if (!image) return;
        // A linked image still selects its exact mapped source span, but the
        // image itself opens the safe display preview rather than navigating
        // away from the document unexpectedly.
        if (image.closest('a')) {
          event.preventDefault();
          event.stopPropagation();
          selectMappedObject(image);
        }
        openImagePreview(image);
      };
      const handleMediaKeydown = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const image = previewImageTarget(event.target);
        if (!image || image.closest('a')) return;
        event.preventDefault();
        event.stopPropagation();
        selectMappedObject(image);
        openImagePreview(image);
      };
      const scheduleVisualSelectionSync = (fallbackTarget: EventTarget | null = null) => {
        pendingVisualSelectionTarget = fallbackTarget;
        if (visualSelectionSchedule) return;
        const run = () => {
          visualSelectionSchedule = undefined;
          const target = pendingVisualSelectionTarget;
          pendingVisualSelectionTarget = null;
          syncVisualSelection(target);
        };
        if (typeof window.requestAnimationFrame === 'function') {
          const frame = window.requestAnimationFrame(run);
          visualSelectionSchedule = () => window.cancelAnimationFrame(frame);
        } else {
          const timer = window.setTimeout(run, 0);
          visualSelectionSchedule = () => window.clearTimeout(timer);
        }
      };
      const handlePointerUp = (event: PointerEvent) => {
        if (blockHandlePointerId === event.pointerId) {
          blockHandlePointerId = undefined;
          pointerGesture = undefined;
          return;
        }
        if (event.target instanceof Element && event.target.closest('.block-handle')) {
          pointerGesture = undefined;
          return;
        }
        if (!pointerGesture || event.pointerId !== pointerGesture.pointerId) {
          if (!(event.target instanceof Node) || !host.contains(event.target)) return;
          scheduleVisualSelectionSync(event.target);
          return;
        }
        const dragged = pointerGesture.moved;
        pointerGesture = undefined;
        if (dragged) suppressClickAfterPointerDrag = true;
        scheduleVisualSelectionSync(event.target);
      };
      const handlePointerCancel = (event: PointerEvent) => {
        if (blockHandlePointerId === event.pointerId) blockHandlePointerId = undefined;
        if (pointerGesture?.pointerId === event.pointerId) pointerGesture = undefined;
      };
      const handleClick = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.closest('.block-handle')) return;
        // Browsers dispatch a click after a text drag. The click is not a
        // second user intent: honoring it would replace the exact projected
        // range with the containing block (especially for cross-block drags).
        if (suppressClickAfterPointerDrag) {
          event.preventDefault();
          event.stopPropagation();
          suppressClickAfterPointerDrag = false;
          return;
        }
        if (!(event.target instanceof Element)) return;
        const target = event.target as HTMLElement;
        if (selectMappedObject(target)) return;
        selectMappedBlock(target);
      };
      const noteHostInteraction = () => { lastHostInteraction = performance.now(); };
      const handleSelectionChange = () => scheduleVisualSelectionSync();
      host.addEventListener('pointerdown', noteHostInteraction, true);
      host.addEventListener('touchstart', noteHostInteraction, { capture: true, passive: true });
      host.addEventListener('keydown', noteHostInteraction, true);
      host.addEventListener('pointerdown', handleBlockHandlePointerDown, true);
      host.addEventListener('pointerdown', handlePointerDown);
      host.addEventListener('pointerover', handlePointerOver);
      host.addEventListener('pointerout', handlePointerOut);
      host.addEventListener('click', handleMediaClick, true);
      host.addEventListener('keydown', handleMediaKeydown, true);
      document.addEventListener('pointermove', handlePointerMove, { passive: true });
      document.addEventListener('pointerup', handlePointerUp);
      document.addEventListener('pointercancel', handlePointerCancel);
      host.addEventListener('click', handleClick);
      host.addEventListener('focusin', handleFocusIn);
      host.addEventListener('focusout', handleFocusOut);
      document.addEventListener('selectionchange', handleSelectionChange);
      return () => {
        host.removeEventListener('pointerdown', noteHostInteraction, true);
        host.removeEventListener('touchstart', noteHostInteraction, true);
        host.removeEventListener('keydown', noteHostInteraction, true);
        host.removeEventListener('pointerdown', handleBlockHandlePointerDown, true);
        host.removeEventListener('pointerdown', handlePointerDown);
        host.removeEventListener('pointerover', handlePointerOver);
        host.removeEventListener('pointerout', handlePointerOut);
        host.removeEventListener('click', handleMediaClick, true);
        host.removeEventListener('keydown', handleMediaKeydown, true);
        document.removeEventListener('pointermove', handlePointerMove);
        document.removeEventListener('pointerup', handlePointerUp);
        document.removeEventListener('pointercancel', handlePointerCancel);
        host.removeEventListener('click', handleClick);
        host.removeEventListener('focusin', handleFocusIn);
        host.removeEventListener('focusout', handleFocusOut);
        document.removeEventListener('selectionchange', handleSelectionChange);
        blockHandlePointerId = undefined;
        pointerGesture = undefined;
        visualSelectionSchedule?.();
        visualSelectionSchedule = undefined;
        pendingVisualSelectionTarget = null;
      };
    },
    reset() {
      lastPointerMapId = null;
      lastVisualSelectionSnapshot = null;
      visualSelectionSchedule?.();
      visualSelectionSchedule = undefined;
      pendingVisualSelectionTarget = null;
    },
  };
}
