// ./src/lib/split-scroll-link.ts
/**
 * Linked scrolling for Split view: scrolling either pane moves the other to the same document position.
 *
 * Both panes are projections of one Markdown source, so the shared coordinate is a fractional authored
 * source offset, never a scrollTop ratio:
 *
 *  - rendered pane: the mapped block under the top edge (refined to the deepest mapped descendant, such as
 *    a list item or table row) and how far through it the edge sits, interpolated across its source span;
 *  - Raw pane: the (possibly wrapped) line under the top edge and how far through it the edge sits.
 *
 * The driving pane's offset is looked up in the peer and the peer's scroller is set so that offset sits at
 * its own top edge. Work is coalesced to one animation frame. Feedback is cut two ways: a scroll event whose
 * value is the one this module just set is an echo and ignored, and a scroll on the pane the user is not
 * touching (a mirrored selection revealing itself, CodeMirror re-measuring) never drives. The pane that
 * last received wheel, touch, pointer or key input is the driver, which also carries touch momentum.
 */

import { lastRenderedAtOrAbove, readingBlocks } from './reading-position';
import { mountStateOf } from './large-document-mount';
import type { SourceSpanLookup } from './raw-view-position';
import { sourceViewport, type SourceViewport } from './source-viewport';

export type SplitPane = 'rendered' | 'source';

export const ECHO_TOLERANCE_PX = 2;
/** A scroll on the pane the user is not touching is ignored for this long after their last input. */
export const INPUT_OWNERSHIP_MS = 1000;
const ECHO_WINDOW_MS = 600;
const MAX_REFINE_CANDIDATES = 400;
/** The last stretch of a scroll eases the peer towards its own end so both panes can reach theirs. */
const END_BLEND_FRACTION = 0.5;
const START_BLEND_PX = 96;

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

interface Span {
  from: number;
  to: number;
}

function renderedRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.rendered-pane .markdown-view');
}

function topInScroller(scroller: HTMLElement, element: HTMLElement): number {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** The smallest mapped descendant of `block` (or `block`) whose span and box both hold the given position. */
function refine(
  block: HTMLElement,
  lookup: SourceSpanLookup,
  holds: (element: HTMLElement, span: Span) => boolean,
): { element: HTMLElement; span: Span } | null {
  const own = block.dataset.mapId ? lookup(block.dataset.mapId) : undefined;
  let best = own && holds(block, own) ? { element: block, span: own } : null;
  const candidates = block.querySelectorAll<HTMLElement>('[data-map-id]');
  const limit = Math.min(candidates.length, MAX_REFINE_CANDIDATES);
  for (let index = 0; index < limit; index += 1) {
    const element = candidates[index]!;
    const span = lookup(element.dataset.mapId!);
    if (!span || !holds(element, span)) continue;
    if (!best || span.to - span.from <= best.span.to - best.span.from) best = { element, span };
  }
  return best ?? (own ? { element: block, span: own } : null);
}

/** Fractional authored source offset at the top edge of the rendered pane, or null when nothing is mounted. */
export function renderedTopPosition(scroller: HTMLElement, root: HTMLElement, lookup: SourceSpanLookup): number | null {
  const blocks = readingBlocks(root);
  if (!blocks.length) return null;
  const edge = scroller.scrollTop;
  const index = lastRenderedAtOrAbove(blocks, (block) => topInScroller(scroller, block), edge);
  const block = blocks[Math.max(0, index)]!;
  const found = refine(block, lookup, (element) => {
    const top = topInScroller(scroller, element);
    return top <= edge + 0.5 && edge < top + element.getBoundingClientRect().height;
  });
  if (!found) return null;
  const top = topInScroller(scroller, found.element);
  const height = Math.max(1, found.element.getBoundingClientRect().height);
  return found.span.from + clamp01((edge - top) / height) * (found.span.to - found.span.from);
}

/** Scroll the rendered pane so the fractional authored `offset` sits at its top edge. Returns false while it cannot be resolved. */
export function scrollRenderedToPosition(scroller: HTMLElement, root: HTMLElement, lookup: SourceSpanLookup, offset: number): number | null {
  const blocks = readingBlocks(root);
  if (!blocks.length) return null;
  let low = 0;
  let high = blocks.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = low + ((high - low) >> 1);
    const id = blocks[middle]!.dataset.mapId;
    const from = id ? lookup(id)?.from : undefined;
    if (from === undefined || from <= offset) {
      if (from !== undefined) found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (found < 0) return null;
  // A time-sliced mount may not have reached the offset yet.
  const lastId = blocks[blocks.length - 1]!.dataset.mapId;
  const lastFrom = lastId ? lookup(lastId)?.from : undefined;
  if (found === blocks.length - 1 && lastFrom !== undefined && lastFrom < offset && mountStateOf(root) === 'partial') return null;
  const block = blocks[found]!;
  const target = refine(block, lookup, (_element, span) => span.from <= offset && offset < Math.max(span.to, span.from + 1));
  if (!target) return null;
  const top = topInScroller(scroller, target.element);
  const height = target.element.getBoundingClientRect().height;
  const span = Math.max(1, target.span.to - target.span.from);
  return top + clamp01((offset - target.span.from) / span) * height;
}

export interface SplitScrollLinkHost {
  /** The rendered pane's scroller (`.rendered-pane`). */
  renderedScroller(): HTMLElement | null;
  lookup: SourceSpanLookup;
  enabled(): boolean;
  /** Test seam; defaults to the mounted editor's viewport. */
  sourceViewport?(): SourceViewport | null;
}

export interface SplitScrollLink {
  start(): void;
  stop(): void;
  /** Align the peer of `origin` now (also used when Split opens or the layout changes). */
  align(origin: SplitPane, settling?: boolean): boolean;
  /** Retry `align` on frames until both panes are mounted, then stop. */
  alignWhenReady(origin: SplitPane): void;
}

/**
 * Peer scrollTop for a driver at `scrollTop`, easing into the peer's own start and end during the driver's
 * first and last stretch. The panes pad their content differently (a margin above the first block, line
 * numbers and padding in the editor), so a pure source-offset mapping would never let the peer reach 0 or its
 * maximum; these blends make both ends reachable from either pane.
 */
export function blendTowardsEnd(target: number, driver: HTMLElement, peerMax: number): number {
  const driverMax = driver.scrollHeight - driver.clientHeight;
  if (driverMax <= 0) return target;
  if (driver.scrollTop < START_BLEND_PX) target *= clamp01(driver.scrollTop / START_BLEND_PX);
  const distance = driverMax - driver.scrollTop;
  const window = driver.clientHeight * END_BLEND_FRACTION;
  if (distance >= window || target >= peerMax) return target;
  const weight = clamp01(1 - distance / window);
  return target + weight * (peerMax - target);
}

export function createSplitScrollLink(host: SplitScrollLinkHost): SplitScrollLink {
  const viewport = () => (host.sourceViewport ? host.sourceViewport() : sourceViewport());
  const expected: Record<SplitPane, { top: number; at: number } | null> = { rendered: null, source: null };
  let lastInput: { pane: SplitPane; at: number } | null = null;
  let pending: SplitPane | null = null;
  let frame: number | undefined;
  let readyFrame: number | undefined;
  let settleFrame: number | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let lastDriver: SplitPane = 'rendered';
  /** False after a deliberate one-sided scroll, until the next scroll the reader makes. */
  let aligned = true;
  let started = false;

  const scrollerOf = (pane: SplitPane): HTMLElement | null => (pane === 'rendered' ? host.renderedScroller() : viewport()?.scroller() ?? null);

  function paneOf(target: EventTarget | null): SplitPane | null {
    if (!(target instanceof Element)) return null;
    if (target.closest('.rendered-pane')) return 'rendered';
    if (target.closest('.source-pane')) return 'source';
    return null;
  }

  function noteInput(event: Event) {
    const pane = paneOf(event.target);
    if (pane) lastInput = { pane, at: performance.now() };
  }

  function onScroll(event: Event) {
    if (!host.enabled()) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const pane: SplitPane | null = target === host.renderedScroller() ? 'rendered' : target === viewport()?.scroller() ? 'source' : null;
    if (!pane) return;
    const echo = expected[pane];
    if (echo && performance.now() - echo.at < ECHO_WINDOW_MS && Math.abs(target.scrollTop - echo.top) <= ECHO_TOLERANCE_PX) {
      expected[pane] = null;
      return;
    }
    if (lastInput && lastInput.pane !== pane && performance.now() - lastInput.at < INPUT_OWNERSHIP_MS) {
      // Something moved the pane the reader is not using on purpose (a mirrored selection revealing
      // itself): leave it there, and do not let a later reflow pull it back to the other pane.
      aligned = false;
      return;
    }
    pending = pane;
    if (frame === undefined) frame = requestAnimationFrame(flush);
  }

  function flush() {
    frame = undefined;
    const pane = pending;
    pending = null;
    if (pane && host.enabled()) align(pane);
  }

  /**
   * One corrective pass a frame after a scroll settles: CodeMirror measures real line heights only once a
   * region has been drawn, so the first mapping of a far jump can be a few lines off.
   */
  function settleSoon(origin: SplitPane) {
    if (settleFrame !== undefined) cancelAnimationFrame(settleFrame);
    settleFrame = requestAnimationFrame(() => {
      settleFrame = undefined;
      if (pending === null && host.enabled()) align(origin, true);
    });
  }

  function align(origin: SplitPane, settling = false): boolean {
    const peer: SplitPane = origin === 'rendered' ? 'source' : 'rendered';
    const driverScroller = scrollerOf(origin);
    const peerScroller = scrollerOf(peer);
    const raw = viewport();
    const root = renderedRoot();
    if (!driverScroller || !peerScroller || !raw || !root) return false;
    let position: number | null;
    if (origin === 'rendered') position = renderedTopPosition(driverScroller, root, host.lookup);
    else position = raw.topPosition();
    if (position === null) return false;
    let top: number | null;
    if (peer === 'source') top = raw.scrollToPosition(position);
    else top = scrollRenderedToPosition(peerScroller, root, host.lookup, position);
    if (top === null) return false;
    const peerMax = Math.max(0, peerScroller.scrollHeight - peerScroller.clientHeight);
    const wanted = Math.min(peerMax, Math.max(0, blendTowardsEnd(top, driverScroller, peerMax)));
    // `scrollToPosition` already moved the Raw pane; clamp/blend by writing the final value once more.
    if (Math.abs(peerScroller.scrollTop - wanted) > 0.5) peerScroller.scrollTop = wanted;
    expected[peer] = { top: peerScroller.scrollTop, at: performance.now() };
    lastDriver = origin;
    aligned = true;
    observeGeometry();
    if (!settling) settleSoon(origin);
    return true;
  }

  const observed = new WeakSet<Element>();
  function observeGeometry() {
    if (!resizeObserver) return;
    const elements = [host.renderedScroller(), renderedRoot(), viewport()?.scroller() ?? null, viewport()?.scroller()?.querySelector('.cm-content') ?? null];
    for (const element of elements) {
      if (element && !observed.has(element)) {
        observed.add(element);
        resizeObserver.observe(element);
      }
    }
  }

  function alignWhenReady(origin: SplitPane) {
    if (readyFrame !== undefined) cancelAnimationFrame(readyFrame);
    const deadline = performance.now() + 4000;
    const step = () => {
      readyFrame = undefined;
      if (!host.enabled()) return;
      if (align(origin) || performance.now() > deadline) return;
      readyFrame = requestAnimationFrame(step);
    };
    readyFrame = requestAnimationFrame(step);
  }

  return {
    start() {
      if (started) return;
      started = true;
      const options = { capture: true, passive: true } as const;
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'] as const) document.addEventListener(type, noteInput, options);
      document.addEventListener('scroll', onScroll, options);
      // A pane resize (window, rotation, a sidebar) or a content reflow (late images, CodeMirror replacing
      // its height estimates once a region is drawn) changes what "the top" maps to in the peer.
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          if (host.enabled() && aligned) alignWhenReady(lastInput?.pane ?? lastDriver);
        });
        observeGeometry();
      }
    },
    stop() {
      if (!started) return;
      started = false;
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'] as const) document.removeEventListener(type, noteInput, true);
      document.removeEventListener('scroll', onScroll, true);
      resizeObserver?.disconnect();
      resizeObserver = undefined;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (readyFrame !== undefined) cancelAnimationFrame(readyFrame);
      if (settleFrame !== undefined) cancelAnimationFrame(settleFrame);
      settleFrame = undefined;
      frame = undefined;
      readyFrame = undefined;
      pending = null;
      expected.rendered = null;
      expected.source = null;
    },
    align,
    alignWhenReady,
  };
}
