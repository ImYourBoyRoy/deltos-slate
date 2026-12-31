import type { RenderedBlock, SourceMap } from './types';
import { inertMediaHtml } from './inert-media-html';
import { performanceMeasure } from './performance';
import type { AttachPace } from './source-map';
import { createSliceScheduler, DEFAULT_SLICE_BUDGET_MS, Slice, type SliceScheduler } from './task-scheduler';

/**
 * The browser can keep small documents cheaper with one native HTML parse.
 * Larger documents are mounted in bounded chunks so the webview can paint,
 * animate the loading surface, and service input between parser batches.
 */
export const LARGE_RENDER_HTML_BYTES = 128 * 1024;
export const LARGE_RENDER_FRAGMENT_COUNT = 80;
/** Blocks mounted before the first yield, so the first screenful paints immediately. */
export const FIRST_REVEAL_BLOCKS = 24;
/** Time budget of one mount slice; the rest of a 16 ms frame is left to style, layout and paint. */
export const MOUNT_SLICE_BUDGET_MS = DEFAULT_SLICE_BUDGET_MS;
const MIN_PARSE_CHARS = 4 * 1024;
const MAX_PARSE_CHARS = 96 * 1024;
const INITIAL_PARSE_CHARS = 16 * 1024;
/** Direct children of a chunk wrapper: bounds the layout work when a chunk scrolls into view. */
const CHUNK_BLOCKS = 48;
const CHUNK_CHARS = 24 * 1024;
/**
 * A single top-level block (list, table, footnote section) at least this large is
 * not parsed in one call: its shell is created empty and its children are parsed
 * and appended in time slices, recursing into oversized children.
 */
export const HUGE_FRAGMENT_CHARS = 64 * 1024;
const MAX_HUGE_DEPTH = 4;
/** Containers whose children can be mounted later without changing parsing. */
const SPLITTABLE_TAGS = new Set(['ol', 'ul', 'dl', 'table', 'thead', 'tbody', 'tfoot', 'blockquote', 'div', 'section', 'details']);
/** Marks a content-visibility wrapper around a run of top-level blocks. */
export const MOUNT_CHUNK_ATTRIBUTE = 'data-mount-chunk';

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
]);

export type MountPhase = 'dom' | 'mapping' | 'complete';

/** How much of a revision is in the DOM; published while a large mount runs. */
export interface MountProgress {
  phase: MountPhase;
  /** Top-level blocks currently in the DOM, in document order. */
  mountedBlocks: number;
  /** Total top-level blocks once known (always known for native block lists), else null. */
  totalBlocks: number | null;
  mountedChars: number;
  totalChars: number;
  /** DOM complete and source-map ids attached. */
  complete: boolean;
}

export interface LargeDocumentMountOptions {
  html: string;
  renderedBlocks?: readonly RenderedBlock[];
  source: string;
  sourceMap: SourceMap;
  isCurrent: () => boolean;
  attachSourceMapIds: (root: ParentNode, source: string, sourceMap: SourceMap) => void;
  /** Time-sliced variant used for chunked mounts when provided. */
  attachSourceMapIdsAsync?: (root: ParentNode, source: string, sourceMap: SourceMap, pace: AttachPace) => Promise<number>;
  /**
   * `progressive`: replace the host's content and let each slice append blocks in
   * document order, so the first screenful is readable immediately.
   * `staged`: build off-DOM and swap at the end, keeping the previous revision
   * (and its scroll position) intact. `auto` (default) is progressive for an empty host.
   */
  reveal?: 'auto' | 'progressive' | 'staged';
  /** First blocks are visible (progressive reveal only). */
  onReveal?: () => void;
  onProgress?: (progress: MountProgress) => void;
  /** Slice time source and yield primitive; tests inject a fake. */
  scheduler?: SliceScheduler;
  /** Time budget of one slice in milliseconds. */
  sliceBudgetMs?: number;
  /**
   * Group blocks after the first screenful into content-visibility chunk
   * wrappers (read-only documents). Use `topLevelBlocks(host)` to enumerate
   * blocks independent of this grouping.
   */
  wrapChunks?: boolean;
  /** Blocks mounted in the first slice before yielding to paint. */
  firstRevealBlocks?: number;
  /** Upper bound on blocks per slice (tests). */
  maxFragmentsPerChunk?: number;
  /** Alias of `sliceBudgetMs`. */
  chunkBudgetMs?: number;
  /** Replaces `scheduler.yieldToMain` (tests). */
  yieldToBrowser?: () => Promise<void>;
}

export interface LargeDocumentMountResult {
  strategy: 'single' | 'chunked';
  fragmentCount: number;
  yieldedChunks: number;
  /** Blocks were visible before the whole revision was staged. */
  revealedEarly: boolean;
}

interface HtmlTagToken {
  end: number;
  name?: string;
  closing: boolean;
  selfClosing: boolean;
}

function tagEnd(html: string, start: number): number | null {
  let quote: string | undefined;
  for (let index = start + 1; index < html.length; index += 1) {
    const character = html[index];
    if (quote) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index + 1;
    }
  }
  return null;
}

function readTagToken(html: string, start: number): HtmlTagToken | null {
  if (html[start] !== '<') return null;
  if (html.startsWith('<!--', start)) {
    const commentEnd = html.indexOf('-->', start + 4);
    return commentEnd < 0
      ? null
      : { end: commentEnd + 3, closing: false, selfClosing: true };
  }
  if (html.startsWith('<![CDATA[', start)) {
    const cdataEnd = html.indexOf(']]>', start + 9);
    return cdataEnd < 0
      ? null
      : { end: cdataEnd + 3, closing: false, selfClosing: true };
  }

  const end = tagEnd(html, start);
  if (end === null) return null;
  const markup = html.slice(start, end);
  if (/^<!|^<\?/.test(markup)) {
    return { end, closing: false, selfClosing: true };
  }
  const match = /^<\s*(\/)?\s*([A-Za-z][\w:-]*)/.exec(markup);
  if (!match?.[2]) return null;
  const name = match[2].toLowerCase();
  const closing = Boolean(match[1]);
  const selfClosing = closing || VOID_TAGS.has(name) || /\/\s*>$/.test(markup);
  return { end, name, closing, selfClosing };
}

/**
 * Stream trusted, sanitized top-level HTML one complete fragment at a time, so a
 * caller can interleave the tokenizing with DOM work instead of scanning a
 * multi-megabyte string in one task. The generator's return value is the
 * unconsumed tail: empty when the markup was well formed, otherwise everything
 * from the first fragment that could not be split safely.
 */
export function* streamTopLevelHtml(html: string): Generator<string, string, void> {
  const stack: string[] = [];
  let fragmentStart = 0;
  let cursor = 0;

  while (cursor < html.length) {
    const nextTag = html.indexOf('<', cursor);
    if (nextTag < 0) break;
    const token = readTagToken(html, nextTag);
    if (!token) return html.slice(fragmentStart);
    cursor = token.end;

    if (!token.name) continue;
    if (token.closing) {
      const expected = stack.pop();
      if (expected !== token.name) return html.slice(fragmentStart);
    } else if (!token.selfClosing) {
      stack.push(token.name);
    }

    if (stack.length === 0) {
      yield html.slice(fragmentStart, cursor);
      fragmentStart = cursor;
    }
  }

  if (stack.length !== 0) return html.slice(fragmentStart);
  if (fragmentStart < html.length) yield html.slice(fragmentStart);
  return '';
}

interface HugeFragmentShell {
  /** Leading text plus the container's open tag. */
  open: string;
  close: string;
  inner: string;
}

/** Locate the container shell of a complete oversized fragment, or null when it must be parsed whole. */
function hugeFragmentShell(fragment: string): HugeFragmentShell | null {
  const start = fragment.search(/\S/);
  if (start < 0) return null;
  const token = readTagToken(fragment, start);
  if (!token?.name || token.closing || token.selfClosing || !SPLITTABLE_TAGS.has(token.name)) return null;
  const close = `</${token.name}>`;
  if (!fragment.endsWith(close) || fragment.length < token.end + close.length) return null;
  return {
    open: fragment.slice(0, token.end),
    close,
    inner: fragment.slice(token.end, fragment.length - close.length),
  };
}

/**
 * Split trusted, sanitized top-level HTML without asking the browser to parse
 * the entire document in one task. The returned fragments join byte-for-byte
 * with the input; malformed markup fails closed and returns null.
 */
export function splitTopLevelHtml(html: string): string[] | null {
  if (!html) return [];
  const fragments: string[] = [];
  const stream = streamTopLevelHtml(html);
  for (;;) {
    const next = stream.next();
    if (next.done) {
      if (next.value) return null;
      break;
    }
    fragments.push(next.value);
  }
  if (!fragments.length) return null;
  return fragments.join('') === html ? fragments : null;
}

export function shouldChunkRenderedHtml(
  html: string,
  renderedBlocks: readonly RenderedBlock[] = [],
): boolean {
  return html.length >= LARGE_RENDER_HTML_BYTES
    || renderedBlocks.length >= LARGE_RENDER_FRAGMENT_COUNT;
}


function blockFragmentsFor(html: string, renderedBlocks: readonly RenderedBlock[]): string[] | null {
  if (!renderedBlocks.length) return null;
  const blocks = renderedBlocks.map((block) => block.html);
  return blocks.join('') === html ? blocks : null;
}

/** Bubbling `CustomEvent<MountProgress>` fired on the host after every mount slice. */
export const MOUNT_PROGRESS_EVENT = 'markdown-mount-progress';
const MOUNT_EVENT = MOUNT_PROGRESS_EVENT;

function publishProgress(host: HTMLElement, progress: MountProgress, onProgress: ((progress: MountProgress) => void) | undefined) {
  host.dataset.mountState = progress.complete ? 'complete' : 'partial';
  host.dataset.mountedBlocks = String(progress.mountedBlocks);
  host.dispatchEvent(new CustomEvent<MountProgress>(MOUNT_EVENT, { detail: progress, bubbles: true }));
  onProgress?.(progress);
}

/** Current mount state of a rendered host: `partial` while a revision is still mounting. */
export function mountStateOf(host: HTMLElement): 'partial' | 'complete' {
  return host.dataset.mountState === 'partial' ? 'partial' : 'complete';
}

/**
 * Resolve when the host's current revision is fully mounted (DOM complete and
 * source-map ids attached); immediately when it already is. Reading-position
 * restore and similar features can await this, or listen for
 * `markdown-mount-progress` (detail: `MountProgress`) to act on a prefix.
 */
export function whenFullyMounted(host: HTMLElement): Promise<void> {
  if (mountStateOf(host) === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const listener = (event: Event) => {
      if ((event as CustomEvent<MountProgress>).detail.complete) {
        host.removeEventListener(MOUNT_EVENT, listener);
        resolve();
      }
    };
    host.addEventListener(MOUNT_EVENT, listener);
  });
}

class MountCancelled extends Error {}

/**
 * Mount one rendered revision in time slices. Native HTML is parsed a few
 * kilobytes at a time and appended in document order; each slice stops at its
 * time budget (or pending input) and yields with a real task boundary, never a
 * frame callback. With a progressive reveal the first screenful is readable
 * after the first slice and the rest follows in the background. Source-map ids
 * are attached after the last block is present, preserving document-wide
 * raw-HTML and inline fallback ordering; that pass is time-sliced too.
 * Staged mounts build in a detached root so an already-visible revision stays
 * intact until the replacement is complete or a newer revision cancels it.
 */
export async function mountRenderedHtml(
  host: HTMLElement,
  options: LargeDocumentMountOptions,
): Promise<LargeDocumentMountResult | null> {
  const {
    html,
    renderedBlocks = [],
    source,
    sourceMap,
    isCurrent,
    attachSourceMapIds,
    attachSourceMapIdsAsync,
    reveal = 'auto',
    onReveal,
    onProgress,
    firstRevealBlocks = FIRST_REVEAL_BLOCKS,
    wrapChunks = false,
    maxFragmentsPerChunk = Number.POSITIVE_INFINITY,
  } = options;
  const baseScheduler = options.scheduler ?? createSliceScheduler();
  const scheduler: SliceScheduler = options.yieldToBrowser
    ? { ...baseScheduler, yieldToMain: options.yieldToBrowser }
    : baseScheduler;
  const budgetMs = Math.max(0, options.sliceBudgetMs ?? options.chunkBudgetMs ?? MOUNT_SLICE_BUDGET_MS);

  if (!isCurrent()) return null;
  if (!shouldChunkRenderedHtml(html, renderedBlocks)) {
    host.innerHTML = inertMediaHtml(html);
    attachSourceMapIds(host, source, sourceMap);
    publishProgress(host, { phase: 'complete', mountedBlocks: host.childElementCount, totalBlocks: host.childElementCount, mountedChars: html.length, totalChars: html.length, complete: true }, onProgress);
    return { strategy: 'single', fragmentCount: 1, yieldedChunks: 0, revealedEarly: false };
  }

  const nativeBlocks = blockFragmentsFor(html, renderedBlocks);
  const stream: Iterator<string, string | undefined> = nativeBlocks
    ? nativeBlocks[Symbol.iterator]() as Iterator<string, undefined>
    : streamTopLevelHtml(html);
  const progressive = reveal === 'progressive'
    || (reveal === 'auto' && (!host.firstElementChild || host.dataset.mountState === 'partial'));
  const target: HTMLElement = progressive ? host : host.cloneNode(false) as HTMLElement;
  const totalChars = html.length;
  const template = document.createElement('template');
  const slice = new Slice(scheduler, budgetMs);
  let mountedBlocks = 0;
  let mountedChars = 0;
  let yieldedChunks = 0;
  let revealed = false;
  let batch: string[] = [];
  let batchChars = 0;
  let parseChars = wrapChunks ? CHUNK_CHARS : INITIAL_PARSE_CHARS;
  let pxPerChar = 0.35;
  let densityMeasured = false;
  let totalBlocks: number | null = nativeBlocks ? nativeBlocks.length : null;

  const progress = (phase: MountPhase): MountProgress => ({
    phase, mountedBlocks, totalBlocks, mountedChars, totalChars, complete: phase === 'complete',
  });
  const checkCurrent = () => { if (!isCurrent()) throw new MountCancelled(); };
  const pace: AttachPace = {
    shouldYield: () => slice.expired(),
    yieldToMain: async () => {
      await scheduler.yieldToMain();
      checkCurrent();
      slice.restart();
    },
  };

  // Parse the pending fragments with one native call and append the nodes.
  // Outside the first screenful and when `wrapChunks` is set, blocks are
  // grouped into content-visibility chunk elements: layout cost per frame
  // grows with the number of direct children of the host (about 0.6 ms per
  // child at 4x CPU slowdown), so 16k top-level blocks made every frame of a
  // 1 MiB mount cost hundreds of milliseconds. One child per ~48 blocks keeps
  // the cost of appending and re-laying out flat.
  const flush = () => {
    if (!batch.length) return;
    const wrap = wrapChunks && mountedBlocks >= firstRevealBlocks;
    const started = scheduler.now();
    template.innerHTML = inertMediaHtml(batch.join(''));
    if (wrap) {
      const chunk = newChunk(batchChars);
      chunk.appendChild(template.content);
      target.appendChild(chunk);
      unsettled.push(chunk);
    } else {
      if (wrapChunks) {
        // The first screenful is on screen, so skipping buys nothing; leaving it
        // uncontained also keeps its internal margins collapsing exactly like the
        // wrapped chunks that follow (list items, quoted blocks).
        for (const element of template.content.children) (element as HTMLElement).style.contentVisibility = 'visible';
      }
      target.appendChild(template.content);
    }
    const elapsed = scheduler.now() - started;
    if (elapsed > 0 && !wrapChunks) {
      const charsPerMs = batchChars / elapsed;
      parseChars = Math.min(MAX_PARSE_CHARS, Math.max(MIN_PARSE_CHARS, Math.round(charsPerMs * Math.max(budgetMs, 1) * 0.5)));
    }
    mountedBlocks += batch.length;
    mountedChars += batchChars;
    batch = [];
    batchChars = 0;
  };
  // Wrappers appended to the live host whose spacing is not yet compensated.
  let unsettled: HTMLElement[] = [];
  const settleMargins = () => {
    if (!progressive) return;
    for (const chunk of unsettled) if (chunk.isConnected) compensateChunkMargin(chunk);
    unsettled = [];
  };
  const newChunk = (chars: number): HTMLElement => {
    const chunk = document.createElement('div');
    chunk.setAttribute(MOUNT_CHUNK_ATTRIBUTE, '');
    chunk.style.containIntrinsicSize = `auto ${Math.max(48, Math.round(chars * pxPerChar))}px`;
    return chunk;
  };
  const markRevealed = () => {
    if (progressive && !revealed && mountedBlocks > 0) {
      revealed = true;
      onReveal?.();
    }
  };
  // Mount an oversized container fragment: create its empty shell, then parse and
  // append its children in time slices (recursing into oversized children), so one
  // multi-hundred-kilobyte list or table never becomes one parse task.
  const mountHuge = async (fragment: string, parent: Element, depth: number): Promise<void> => {
    const split = depth < MAX_HUGE_DEPTH ? hugeFragmentShell(fragment) : null;
    template.innerHTML = split ? split.open + split.close : inertMediaHtml(fragment);
    const shell = split ? template.content.lastElementChild : null;
    parent.appendChild(template.content);
    if (!split || !shell) return;
    const children = streamTopLevelHtml(split.inner);
    let pending: string[] = [];
    let pendingChars = 0;
    const flushPending = () => {
      if (!pending.length) return;
      template.innerHTML = inertMediaHtml(pending.join(''));
      shell.appendChild(template.content);
      pending = [];
      pendingChars = 0;
    };
    for (;;) {
      const next = children.next();
      const piece = next.value;
      if (piece) {
        if (piece.length >= HUGE_FRAGMENT_CHARS) {
          flushPending();
          await mountHuge(piece, shell, depth + 1);
        } else {
          pending.push(piece);
          pendingChars += piece.length;
          if (pendingChars >= CHUNK_CHARS) flushPending();
        }
      }
      if (next.done) break;
      if (slice.expired()) {
        flushPending();
        yieldedChunks += 1;
        markRevealed();
        await scheduler.yieldToMain();
        checkCurrent();
        slice.restart();
      }
    }
    flushPending();
  };
  // Pixels of laid-out height per HTML character, measured on the first
  // screenful with the real width, font and reading preferences. Sizes the
  // not-yet-rendered chunks so the scrollbar stays close to the final length.
  const measureDensity = () => {
    if (!wrapChunks || !progressive || densityMeasured || mountedChars === 0) return;
    densityMeasured = true;
    const style = getComputedStyle(host);
    const height = host.scrollHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
    if (height > 0) pxPerChar = Math.min(1.5, Math.max(0.08, height / mountedChars));
  };

  try {
    if (progressive) host.replaceChildren();
    publishProgress(host, progress('dom'), onProgress);
    let exhausted = false;
    while (!exhausted) {
      slice.restart();
      const sliceStartedAt = scheduler.now();
      const sliceStartBlocks = mountedBlocks;
      for (;;) {
        const next = stream.next();
        if (next.done) {
          // Malformed markup stops the streaming splitter; the browser parser
          // recovers the remaining tail as one more fragment.
          if (next.value) { batch.push(next.value); batchChars += next.value.length; }
          exhausted = true;
          break;
        }
        if (next.value.length >= HUGE_FRAGMENT_CHARS) {
          flush();
          measureDensity();
          const wrapHuge = wrapChunks && mountedBlocks >= firstRevealBlocks;
          const holder = wrapHuge ? newChunk(next.value.length) : target;
          if (wrapHuge) {
            target.appendChild(holder);
            unsettled.push(holder as HTMLElement);
          }
          await mountHuge(next.value, holder, 0);
          mountedBlocks += 1;
          mountedChars += next.value.length;
          if (slice.expired() || (!revealed && mountedBlocks >= firstRevealBlocks)) break;
          continue;
        }
        batch.push(next.value);
        batchChars += next.value.length;
        const afterFirst = revealed || mountedBlocks >= firstRevealBlocks;
        if (batchChars >= parseChars || (wrapChunks && afterFirst && batch.length >= CHUNK_BLOCKS)) flush();
        const inSlice = mountedBlocks + batch.length - sliceStartBlocks;
        if (inSlice >= maxFragmentsPerChunk) break;
        if (!revealed && mountedBlocks + batch.length >= firstRevealBlocks) break;
        if (slice.expired()) break;
      }
      flush();
      settleMargins();
      performanceMeasure('large-mount.slice', sliceStartedAt, { blocks: mountedBlocks, chars: mountedChars, wrapped: wrapChunks });
      if (exhausted) totalBlocks = mountedBlocks;
      if (progressive && !revealed && mountedBlocks > 0) {
        revealed = true;
        onReveal?.();
      }
      publishProgress(host, progress('dom'), onProgress);
      if (exhausted) break;
      revealed = true;
      checkCurrent();
      yieldedChunks += 1;
      await scheduler.yieldToMain();
      checkCurrent();
      measureDensity();
    }

    publishProgress(host, progress('mapping'), onProgress);
    slice.restart();
    if (attachSourceMapIdsAsync) await attachSourceMapIdsAsync(target, source, sourceMap, pace);
    else attachSourceMapIds(target, source, sourceMap);
    checkCurrent();
    if (!progressive) {
      // Move the nodes through a fragment: spreading every top-level node into
      // `replaceChildren(...)` overflows the call stack past ~100k blocks.
      const mounted = document.createDocumentFragment();
      while (target.firstChild) mounted.appendChild(target.firstChild);
      host.replaceChildren(mounted);
      // The detached build could not read computed spacing: settle every chunk now.
      slice.restart();
      for (const chunk of host.querySelectorAll<HTMLElement>(`:scope > [${MOUNT_CHUNK_ATTRIBUTE}]`)) {
        compensateChunkMargin(chunk);
        if (pace.shouldYield()) await pace.yieldToMain();
      }
    }
    publishProgress(host, progress('complete'), onProgress);
    return {
      strategy: mountedBlocks > 1 ? 'chunked' : 'single',
      fragmentCount: mountedBlocks,
      yieldedChunks,
      revealedEarly: progressive && yieldedChunks > 0,
    };
  } catch (error) {
    if (error instanceof MountCancelled) return null;
    throw error;
  }
}

const cssPixels = (value: string): number => Number.parseFloat(value) || 0;
const MAX_MARGIN_DEPTH = 4;

type EdgeSpacing = `${'margin' | 'padding'}-block-${'start' | 'end'}`;

/**
 * A block's margin or padding in pixels. `getComputedStyle` reports the *used*
 * value of these, so asking for one inside a `content-visibility: auto` chunk
 * lays out the off-screen content the chunk exists to skip: on a 128 KiB
 * document that was the largest part of every split-view edit. The typed map
 * holds the computed value and needs style only. Percentages and `calc()` with
 * them do depend on layout, and older webviews have no map: both use the old way.
 */
function edgeSpacing(element: Element, style: CSSStyleDeclaration, property: EdgeSpacing): number {
  const value = element.computedStyleMap?.().get(property);
  if (value && 'unit' in value && value.unit === 'px' && 'value' in value) return Number(value.value);
  return cssPixels(style.getPropertyValue(property));
}

/**
 * The positive margin a block presents at its start or end edge once margins
 * that collapse through its first/last child are included: a list's first item
 * margin joins the list's own, but padding, a border or a new formatting context
 * stops the collapse.
 */
function collapsedEdgeMargin(element: Element, edge: 'start' | 'end'): number {
  let margin = 0;
  let current: Element | null = element;
  for (let depth = 0; current && depth <= MAX_MARGIN_DEPTH; depth += 1) {
    const style = getComputedStyle(current);
    margin = Math.max(margin, edgeSpacing(current, style, `margin-block-${edge}`));
    const closed = (edge === 'start' ? style.borderBlockStartWidth : style.borderBlockEndWidth) !== '0px'
      || edgeSpacing(current, style, `padding-block-${edge}`) > 0
      || (style.display !== 'block' && style.display !== 'list-item')
      || style.overflowY !== 'visible'
      || style.contain.includes('layout');
    if (closed) break;
    current = edge === 'start' ? current.firstElementChild : current.lastElementChild;
  }
  return margin;
}

/**
 * A chunk wrapper (content-visibility: auto) is an independent formatting
 * context, so the bottom margin of its last block and the top margin of the next
 * chunk's first block stack instead of collapsing to the larger of the two. A
 * negative top margin on the wrapper of exactly the smaller of the two restores
 * the flat layout's spacing (positive and negative margins sum when collapsing).
 * Reads computed style, so the chunk and its predecessor must be in the document.
 */
export function compensateChunkMargin(chunk: HTMLElement): void {
  const first = chunk.firstElementChild;
  const previous = chunk.previousElementSibling;
  if (!first || !previous) {
    chunk.style.marginBlockStart = '';
    return;
  }
  const previousBlock = previous.hasAttribute(MOUNT_CHUNK_ATTRIBUTE) ? previous.lastElementChild : previous;
  const top = collapsedEdgeMargin(first, 'start');
  const bottom = previousBlock ? collapsedEdgeMargin(previousBlock, 'end') : 0;
  const trim = Math.min(top, bottom);
  chunk.style.marginBlockStart = trim > 0 ? `-${trim}px` : '';
}

/**
 * The mounted top-level blocks in document order, looking through chunk
 * wrappers so callers do not depend on how a large document was grouped.
 */
export function topLevelBlocks(root: ParentNode): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  for (const child of root.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.hasAttribute(MOUNT_CHUNK_ATTRIBUTE)) {
      for (const inner of child.children) if (inner instanceof HTMLElement) blocks.push(inner);
    } else {
      blocks.push(child);
    }
  }
  return blocks;
}
