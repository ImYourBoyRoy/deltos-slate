/**
 * Reading position as a structural anchor instead of a pixel offset.
 *
 * A pixel scrollTop stops meaning anything once the text re-wraps (window
 * resize, phone rotation, font size, a late image). The position is therefore
 * stored as "the nearest heading at or above the reading line, N top-level
 * blocks after it, and R of the way through that block", with the plain
 * whole-document fraction as the fallback when the heading is gone.
 */

import { runSteps, type Steps } from './cooperative';
import { topLevelBlocksSteps } from './heading-collapse';
import { MOUNT_CHUNK_ATTRIBUTE } from './large-document-mount';

/** Set by heading folds on blocks hidden inside a collapsed section. */
const FOLD_HIDDEN = 'data-fold-hidden';

export interface ReadingPosition {
  /** Heading id (slug) the position hangs off, or null above the first heading. */
  heading: string | null;
  /** Top-level blocks after the heading (or after the start when heading is null). */
  block: number;
  /** 0..1 progress through that block. */
  ratio: number;
  /** 0..1 whole-document scroll fraction (fallback). */
  fraction: number;
}

/** Distance below the scroller's top edge that counts as "the line being read". */
/**
 * Set on the rendered article while the reader scrolls it on purpose (an
 * in-document link, the outline). The block selection a click also creates
 * must not recentre the clicked block over that scroll.
 */
export const READER_NAVIGATING_ATTRIBUTE = 'data-reader-navigating';
export const READING_LINE_PX = 24;

const HEADING = /^H[1-6]$/;

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/**
 * Top-level content blocks of a rendered article, in document order. Prefers
 * source-mapped roots (nested mapped nodes are skipped); falls back to the
 * direct children so a fixture without source maps still works.
 */
export function readingBlocks(root: HTMLElement): HTMLElement[] {
  return runSteps(readingBlocksSteps(root));
}

/** `readingBlocks` in steps, so a very large article is enumerated without one long task. */
export function* readingBlocksSteps(root: HTMLElement): Steps<HTMLElement[]> {
  // Looks through the chunk wrappers of a large read-only mount; one pass over
  // the top-level children instead of a query over every mapped element.
  const top = yield* topLevelBlocksSteps(root);
  const mapped = top.filter((element) => element.hasAttribute('data-map-id'));
  if (mapped.length) return mapped;
  // Mapped nodes nested in unmapped wrappers: worth finding in a small article,
  // never worth a document-wide query in a large one.
  if (top.length <= 2000) {
    const nested = [...root.querySelectorAll<HTMLElement>('[data-map-id]')]
      .filter((element) => !element.parentElement?.closest('[data-map-id]') && root.contains(element));
    if (nested.length) return nested.filter((element) => !element.classList.contains('block-handle-layer'));
  }
  return top;
}

export function isHeadingBlock(element: Element): boolean {
  return HEADING.test(element.tagName);
}

/** Which element scrolls this article: the nearest scrollable ancestor. */
export function findScroller(from: Element | null): HTMLElement | null {
  for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node;
  }
  return null;
}

function isRendered(element: HTMLElement): boolean {
  // A folded block is known from its attribute; asking for its geometry would
  // force layout of whatever else is stale around it.
  return !element.hasAttribute(FOLD_HIDDEN) && element.getClientRects().length > 0;
}

/** The chunk wrapper a block of a large read-only mount sits in, if any. */
function chunkOf(element: HTMLElement): HTMLElement | null {
  const parent = element.parentElement;
  return parent?.hasAttribute(MOUNT_CHUNK_ATTRIBUTE) ? parent : null;
}

/** Binary search for the last rendered element in `[start, end]` whose top is at or above `line`. */
function searchRange(
  elements: readonly HTMLElement[],
  start: number,
  end: number,
  topOf: (element: HTMLElement) => number,
  line: number,
): number {
  let low = start;
  let high = end;
  let found = -1;
  while (low <= high) {
    const middle = low + ((high - low) >> 1);
    let probe = middle;
    while (probe <= high && !isRendered(elements[probe]!)) probe += 1;
    if (probe > high) {
      high = middle - 1;
    } else if (topOf(elements[probe]!) <= line) {
      found = probe;
      low = probe + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/**
 * Index of the last rendered element whose top is at or above `line`, or -1.
 * Elements are in document order, so their tops never decrease: a binary
 * search reads O(log n) geometry instead of every element. Inside a skipped
 * `content-visibility` chunk every read forces layout of that chunk, so when
 * the elements sit in chunk wrappers the search first narrows down by the
 * wrappers' own geometry (a skipped wrapper has its intrinsic size and costs
 * nothing) and only then looks at the blocks of the one chunk holding the line,
 * which is on screen and already laid out. Unrendered (folded) elements are
 * skipped.
 */
export function lastRenderedAtOrAbove(
  elements: readonly HTMLElement[],
  topOf: (element: HTMLElement) => number,
  line: number,
): number {
  if (!elements.length) return -1;
  if (!chunkOf(elements[0]!) && !chunkOf(elements[elements.length - 1]!)) {
    return searchRange(elements, 0, elements.length - 1, topOf, line);
  }
  // Coarse: the last element whose chunk (or itself, outside a chunk) starts at or above the line.
  let low = 0;
  let high = elements.length - 1;
  let coarse = -1;
  while (low <= high) {
    const middle = low + ((high - low) >> 1);
    const anchor = chunkOf(elements[middle]!) ?? elements[middle]!;
    if (topOf(anchor) <= line) {
      coarse = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (coarse < 0) return -1;
  // Fine: the blocks of that chunk, then fall back to earlier elements if none qualifies.
  const chunk = chunkOf(elements[coarse]!);
  let start = coarse;
  if (chunk) while (start > 0 && chunkOf(elements[start - 1]!) === chunk) start -= 1;
  else start = coarse;
  const found = searchRange(elements, start, coarse, topOf, line);
  if (found >= 0) return found;
  return start > 0 ? searchRange(elements, Math.max(0, start - 64), start - 1, topOf, line) : -1;
}

/** Top of `element` in the scroller's scroll coordinates. */
function offsetInScroller(scroller: HTMLElement, element: HTMLElement): number {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

export function scrollFraction(scroller: HTMLElement): number {
  const range = scroller.scrollHeight - scroller.clientHeight;
  return range > 0 ? clamp01(scroller.scrollTop / range) : 0;
}

/**
 * Describe where the reader is. `blocks` may include blocks hidden by a fold;
 * the visible block under the reading line is found first, then the heading
 * is searched backwards through the full list so the index stays stable.
 */
export function captureReadingPosition(
  scroller: HTMLElement,
  blocks: readonly HTMLElement[],
  readingLine: number = READING_LINE_PX,
): ReadingPosition | null {
  if (!blocks.length) return null;
  const line = scroller.scrollTop + readingLine;
  const current = lastRenderedAtOrAbove(blocks, (block) => offsetInScroller(scroller, block), line);
  if (current < 0) {
    return { heading: null, block: 0, ratio: 0, fraction: scrollFraction(scroller) };
  }
  let headingIndex = current;
  while (headingIndex >= 0 && !(isHeadingBlock(blocks[headingIndex]!) && blocks[headingIndex]!.id)) headingIndex -= 1;
  const block = blocks[current]!;
  const top = offsetInScroller(scroller, block);
  const height = Math.max(1, block.getBoundingClientRect().height);
  return {
    heading: headingIndex >= 0 ? blocks[headingIndex]!.id : null,
    block: headingIndex >= 0 ? current - headingIndex : current,
    ratio: clamp01((line - top) / height),
    fraction: scrollFraction(scroller),
  };
}

/** Scroll offset (px) that puts `position` on the reading line, or null when it cannot be resolved. */
export function resolveReadingPosition(
  scroller: HTMLElement,
  blocks: readonly HTMLElement[],
  position: ReadingPosition,
  readingLine: number = READING_LINE_PX,
): number | null {
  let target: HTMLElement | undefined;
  let ratio = clamp01(position.ratio);
  if (position.heading) {
    const headingIndex = blocks.findIndex((block) => isHeadingBlock(block) && block.id === position.heading);
    if (headingIndex >= 0) {
      const wanted = Math.min(blocks.length - 1, headingIndex + Math.max(0, position.block));
      // A block folded away since the position was saved resolves to the
      // nearest visible block before it (at worst, the heading itself).
      let index = wanted;
      while (index > headingIndex && !isRendered(blocks[index]!)) index -= 1;
      if (index !== wanted) ratio = 0;
      target = blocks[index];
    }
  } else if (position.heading === null && blocks.length) {
    const wanted = Math.min(blocks.length - 1, Math.max(0, position.block));
    let index = wanted;
    while (index > 0 && !isRendered(blocks[index]!)) index -= 1;
    if (index !== wanted) ratio = 0;
    target = blocks[index];
  }
  const range = scroller.scrollHeight - scroller.clientHeight;
  if (!target || !isRendered(target)) {
    return range > 0 ? Math.round(clamp01(position.fraction) * range) : null;
  }
  const top = offsetInScroller(scroller, target);
  const height = target.getBoundingClientRect().height;
  const wanted = top + ratio * height - readingLine;
  return Math.max(0, Math.min(Math.max(0, range), Math.round(wanted)));
}

/** True when the position is far enough from the top to deserve "Continue". */
export function isFarFromTop(scroller: HTMLElement, offset: number | null, screens = 1.5): boolean {
  return offset !== null && offset > scroller.clientHeight * screens;
}

/** Stable equality so unchanged scroll stops do not rewrite the native store. */
export function samePosition(left: ReadingPosition | null, right: ReadingPosition | null): boolean {
  if (!left || !right) return left === right;
  return left.heading === right.heading
    && left.block === right.block
    && Math.abs(left.ratio - right.ratio) < 0.02
    && Math.abs(left.fraction - right.fraction) < 0.002;
}

/** Near the very top there is nothing worth remembering. */
export function isNearTop(position: ReadingPosition | null): boolean {
  return !position || position.fraction < 0.005;
}
