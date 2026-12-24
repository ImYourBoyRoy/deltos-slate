/**
 * Keeps the reader's place when a phone switches between the Rendered and Raw views.
 *
 * Both views are projections of one Markdown source, so the place is carried as an authored source
 * offset: the rendered pane reports the source offset of the block under the reading line (through the
 * source map), the Raw editor scrolls its line to the top, and the other way round. Neither pane has
 * to be mounted at the same time; the target is retried briefly while it mounts.
 */

import { findScroller, READING_LINE_PX, readingBlocks, lastRenderedAtOrAbove } from './reading-position';
import { mountStateOf } from './large-document-mount';
import { sourceViewport } from './source-viewport';

export interface SourceSpanLookup {
  (mapId: string): { from: number; to: number } | undefined;
}

const MOUNT_WAIT_MS = 4000;

function renderedRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.rendered-pane .markdown-view');
}

function topOf(scroller: HTMLElement, element: HTMLElement): number {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** Source offset of the rendered block under the reading line, or null when nothing is mounted. */
export function renderedTopSourceOffset(lookup: SourceSpanLookup): number | null {
  const root = renderedRoot();
  const scroller = findScroller(root);
  if (!root || !scroller) return null;
  const blocks = readingBlocks(root);
  if (!blocks.length) return null;
  const line = scroller.scrollTop + READING_LINE_PX;
  const index = lastRenderedAtOrAbove(blocks, (block) => topOf(scroller, block), line);
  const block = blocks[Math.max(0, index)];
  const id = block?.dataset.mapId;
  return id ? lookup(id)?.from ?? null : null;
}

/** Scroll the rendered pane to the block holding `offset`. Returns false while nothing can be resolved yet. */
function scrollRenderedToSourceOffset(lookup: SourceSpanLookup, offset: number): boolean {
  const root = renderedRoot();
  const scroller = findScroller(root);
  if (!root || !scroller) return false;
  const blocks = readingBlocks(root);
  if (!blocks.length) return false;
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
  if (found < 0) return false;
  // A time-sliced mount may not have reached the offset yet; keep waiting unless this is the last block.
  const lastId = blocks[blocks.length - 1]!.dataset.mapId;
  const lastFrom = lastId ? lookup(lastId)?.from : undefined;
  if (found === blocks.length - 1 && lastFrom !== undefined && lastFrom < offset && mountStateOf(root) === 'partial') return false;
  scroller.scrollTop = Math.max(0, topOf(scroller, blocks[found]!) - READING_LINE_PX);
  return true;
}

/** Retry `attempt` on animation frames until it succeeds or the mount deadline passes. */
function whenReady(attempt: () => boolean): void {
  const deadline = performance.now() + MOUNT_WAIT_MS;
  const step = () => {
    if (attempt() || performance.now() > deadline) return;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Authored source offset at the top of the Raw editor, or null when it is not mounted. */
export function rawTopSourceOffset(): number | null {
  return sourceViewport()?.topOffset() ?? null;
}

/** Scroll the Raw editor to `offset` as soon as it exists. */
export function revealRawSourceOffset(offset: number): void {
  whenReady(() => {
    const viewport = sourceViewport();
    if (!viewport) return false;
    viewport.reveal(offset);
    return true;
  });
}

/** Scroll the rendered pane to `offset` as soon as its blocks exist. */
export function revealRenderedSourceOffset(lookup: SourceSpanLookup, offset: number): void {
  whenReady(() => scrollRenderedToSourceOffset(lookup, offset));
}
