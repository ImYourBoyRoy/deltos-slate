import type { MappedSpan, SourceMap } from './types';
import { spanTableFor, type SpanTable } from './span-table';
import type { TextSelection } from './formatting';
import { mappedHtmlElementDescriptors, normalizeMarkupAttribute } from './html-sub-spans';
import { performanceSpan } from './performance';
import { runSteps, runStepsSliced, sortInSlices, type Pace, type Steps } from './cooperative';

const encoder = new TextEncoder();
const SUPPORTED_SOURCE_MAP_VERSION = 1;

function utf8ByteLength(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * Source maps are only valid for the decoded source revision that produced them.
 * Callers must compare against the source hash returned by the current render.
 */
export function sourceMapMatchesHash(sourceMap: SourceMap, expectedSourceHash: string): boolean {
  return sourceMap.version === SUPPORTED_SOURCE_MAP_VERSION && sourceMap.sourceHash === expectedSourceHash;
}

/** Sources shorter than this are walked directly; longer ones use the checkpoint index. */
const DIRECT_BYTE_WALK_MAX_CHARS = 2048;
let lastByteIndex: SourceByteIndex | undefined;

/**
 * Checkpoint index for the most recently converted source. Callers convert many
 * offsets of one source in a row (per image, per raw-HTML tag, per issue), and
 * walking from the start each time made a 1 MiB document spend seconds here.
 */
function byteIndexForSource(source: string): SourceByteIndex {
  if (lastByteIndex?.source === source) {
    // Equal content, possibly a different string object: adopt the caller's so
    // the next comparison is a pointer check instead of a document-sized one.
    lastByteIndex.source = source;
    return lastByteIndex;
  }
  lastByteIndex = buildSourceByteIndex(source);
  return lastByteIndex;
}

/** Convert a UTF-8 byte offset into a JavaScript UTF-16 string offset. */
export function utf8ByteOffsetToUtf16(source: string, byteOffset: number): number | null {
  if (!Number.isInteger(byteOffset) || byteOffset < 0) return null;
  if (source.length > DIRECT_BYTE_WALK_MAX_CHARS) return indexedByteOffsetToUtf16(byteIndexForSource(source), byteOffset);

  let bytes = 0;
  let utf16Offset = 0;
  for (const codePoint of source) {
    if (bytes === byteOffset) return utf16Offset;
    bytes += utf8ByteLength(codePoint.codePointAt(0) ?? 0);
    utf16Offset += codePoint.length;
    if (bytes > byteOffset) return null;
  }
  return bytes === byteOffset ? utf16Offset : null;
}

interface SourceByteIndex {
  source: string;
  readonly byteLength: number;
  /** Parallel arrays: UTF-8 byte offset and UTF-16 offset at sampled code points. */
  readonly checkpointBytes: number[];
  readonly checkpointUnits: number[];
}

/** Code points between sampled byte/UTF-16 checkpoints. */
const BYTE_CHECKPOINT_INTERVAL = 1024;
const sourceByteIndexes = new WeakMap<SourceMap, SourceByteIndex>();

/**
 * Span lookup by map id. Native maps are typed-array tables that resolve an id
 * by parsing it (kind/start/end/occurrence) and binary searching the start
 * column; ordinary span arrays get a lazily built, cached id index. The first
 * span with an id wins, exactly like the linear `find` both replace. Per-block
 * callers on large documents were otherwise quadratic.
 */
export function mappedSpanForId(sourceMap: SourceMap, mapId: string): MappedSpan | null {
  const table = spanTableFor(sourceMap);
  const index = table.indexOfId(mapId);
  return index < 0 ? null : table.spanAt(index);
}

function spansAtRange(table: SpanTable, start: number, end: number): MappedSpan[] {
  return table.indicesAtRange(start, end).map((index) => table.spanAt(index));
}

function spansOfKind(table: SpanTable, kind: string): MappedSpan[] {
  return table.indicesOfKind(kind).map((index) => table.spanAt(index));
}

function spanForId(sourceMap: SourceMap, mapId: string): MappedSpan | null {
  return mappedSpanForId(sourceMap, mapId);
}

/**
 * One pass over the source records sampled byte/UTF-16 checkpoints so each
 * byte-offset conversion walks at most one interval instead of the whole
 * document, and the UTF-8 length is known without re-encoding the source.
 */
function sourceByteIndexFor(source: string, sourceMap: SourceMap): SourceByteIndex {
  const cached = sourceByteIndexes.get(sourceMap);
  if (cached && cached.source === source) return cached;
  const index = byteIndexForSource(source);
  sourceByteIndexes.set(sourceMap, index);
  return index;
}

function buildSourceByteIndex(source: string): SourceByteIndex {
  const checkpointBytes = [0];
  const checkpointUnits = [0];
  let bytes = 0;
  let units = 0;
  let count = 0;
  while (units < source.length) {
    const codePoint = source.codePointAt(units) ?? 0;
    bytes += utf8ByteLength(codePoint);
    units += codePoint > 0xffff ? 2 : 1;
    count += 1;
    if (count % BYTE_CHECKPOINT_INTERVAL === 0) {
      checkpointBytes.push(bytes);
      checkpointUnits.push(units);
    }
  }
  return { source, byteLength: bytes, checkpointBytes, checkpointUnits };
}

function indexedByteOffsetToUtf16(index: SourceByteIndex, byteOffset: number): number | null {
  if (!Number.isInteger(byteOffset) || byteOffset < 0) return null;
  let low = 0;
  let high = index.checkpointBytes.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((index.checkpointBytes[middle] ?? 0) <= byteOffset) low = middle;
    else high = middle - 1;
  }
  let bytes = index.checkpointBytes[low] ?? 0;
  let units = index.checkpointUnits[low] ?? 0;
  const source = index.source;
  for (;;) {
    if (bytes === byteOffset) return units;
    if (units >= source.length) return null;
    const codePoint = source.codePointAt(units) ?? 0;
    bytes += utf8ByteLength(codePoint);
    units += codePoint > 0xffff ? 2 : 1;
    if (bytes > byteOffset) return null;
  }
}

/**
 * Find the visible-text portion of one mapped Markdown object. This is used
 * only for selection projection; if the syntax is ambiguous, returning null
 * deliberately keeps the selection at the owning map object.
 */
export function visibleTextRangeInMarkdown(
  kind: string,
  markdown: string,
  visibleText: string,
): TextSelection | null {
  const direct = (from: number, to: number): TextSelection | null =>
    markdown.slice(from, to) === visibleText ? { from, to } : null;

  if (kind === 'heading') {
    const match = /^(?:\s*#{1,6}\s+)([\s\S]*)$/.exec(markdown);
    return match ? direct(match[0].length - (match[1] ?? '').length, markdown.length) : direct(0, markdown.length);
  }
  if (kind === 'list_item' || kind === 'task_item') {
    const marker = /^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/.exec(markdown);
    return marker ? direct(marker[0].length, markdown.length) : direct(0, markdown.length);
  }

  if (kind === 'table_cell') {
    const trimmedStart = markdown.search(/\S/);
    const leadingPipe = trimmedStart >= 0 && markdown[trimmedStart] === '|';
    const trimmedEnd = markdown.trimEnd().length;
    const trailingPipe = trimmedEnd > 0 && markdown[trimmedEnd - 1] === '|';
    let from = leadingPipe ? trimmedStart + 1 : 0;
    let to = trailingPipe ? trimmedEnd - 1 : markdown.length;
    while (from < to && /\s/.test(markdown[from] ?? '')) from += 1;
    while (to > from && /\s/.test(markdown[to - 1] ?? '')) to -= 1;
    return direct(from, to);
  }

  if (kind === 'details_summary') {
    const opening = /<summary\b[^>]*>/i.exec(markdown);
    if (!opening) return null;
    const bodyStart = opening.index + opening[0].length;
    const closing = /<\/summary\s*>/i.exec(markdown.slice(bodyStart));
    if (!closing) return null;
    return direct(bodyStart, bodyStart + closing.index);
  }

  const wrappers: Record<string, Array<[string, string]>> = {
    strong: [['**', '**'], ['__', '__']],
    emphasis: [['*', '*'], ['_', '_']],
    strikethrough: [['~~', '~~']],
    underline: [['<ins>', '</ins>'], ['<u>', '</u>']],
    subscript: [['<sub>', '</sub>']],
    superscript: [['<sup>', '</sup>']],
    highlight: [['<mark>', '</mark>']],
    inline_code: [['`', '`']],
  };
  for (const [opening, closing] of wrappers[kind] ?? []) {
    if (markdown.startsWith(opening) && markdown.endsWith(closing) && markdown.length >= opening.length + closing.length) {
      const match = direct(opening.length, markdown.length - closing.length);
      if (match) return match;
    }
  }

  if (kind === 'link' && markdown.startsWith('[')) {
    const labelEnd = markdown.indexOf('](');
    if (labelEnd > 0) return direct(1, labelEnd);
  }
  // Never claim that rendered text is source-contiguous when Markdown syntax
  // was removed by the renderer. Callers may use this helper for a whole
  // object fallback, but must not turn a mixed inline block into a range that
  // cuts through `**`, link destinations, or other syntax.
  return markdown === visibleText ? direct(0, markdown.length) : null;
}

interface VisibleTextProjection {
  text: string;
  /** Source position to use when a selection starts at each visible boundary. */
  sourceStarts: number[];
  /** Source position to use when a selection ends at each visible boundary. */
  sourceEnds: number[];
}

function appendProjection(
  projection: VisibleTextProjection,
  visible: string,
  sourceStart: number,
  sourceEnd: number,
) {
  if (!visible) return;
  // A source segment that renders byte-for-byte as the same JavaScript text
  // can be mapped at code-point boundaries. Transformed segments (HTML
  // entities, for example) are treated as one conservative source span.
  const existingBoundary = projection.sourceStarts.length - 1;
  if (existingBoundary >= 0) projection.sourceStarts[existingBoundary] = sourceStart;
  projection.text += visible;
  for (let index = 0; index < visible.length; index += 1) {
    projection.sourceStarts.push(index === visible.length - 1 ? sourceEnd : sourceStart);
    projection.sourceEnds.push(index === visible.length - 1 ? sourceEnd : sourceStart);
  }
}

function appendExactProjection(
  projection: VisibleTextProjection,
  source: string,
  sourceStart: number,
  sourceEnd: number,
) {
  const visible = source.slice(sourceStart, sourceEnd);
  if (!visible) return;
  const existingBoundary = projection.sourceStarts.length - 1;
  if (existingBoundary >= 0) projection.sourceStarts[existingBoundary] = sourceStart;
  projection.text += visible;
  for (let index = sourceStart; index < sourceEnd;) {
    const codePoint = source.codePointAt(index);
    if (codePoint === undefined) return;
    const next = index + String.fromCodePoint(codePoint).length;
    // Keep one boundary per UTF-16 code unit so JavaScript selections and
    // DOM Range offsets remain addressable, but never expose a source range
    // that claims to split a surrogate pair.
    for (let unit = index; unit < next; unit += 1) {
      const boundary = unit + 1 === next ? next : index;
      projection.sourceStarts.push(boundary);
      projection.sourceEnds.push(boundary);
    }
    index = next;
  }
}

function appendNestedProjection(
  projection: VisibleTextProjection,
  nested: VisibleTextProjection,
  sourceOffset: number,
) {
  if (!nested.text) return;
  const existingBoundary = projection.sourceStarts.length - 1;
  if (existingBoundary >= 0) {
    projection.sourceStarts[existingBoundary] = sourceOffset + (nested.sourceStarts[0] ?? 0);
  }
  projection.text += nested.text;
  nested.sourceStarts.slice(1).forEach((boundary) => {
    projection.sourceStarts.push(sourceOffset + boundary);
  });
  nested.sourceEnds.slice(1).forEach((boundary) => {
    projection.sourceEnds.push(sourceOffset + boundary);
  });
}

function matchingDelimiter(source: string, opening: string, from: number): number | null {
  const closing = source.indexOf(opening, from);
  return closing >= 0 ? closing : null;
}

const wordCharacter = /[\p{L}\p{N}]/u;

/**
 * Where emphasis opened at `start` ends, or null when these characters are plain text: spaces inside
 * the marks (`5 * 3`) and underscores inside a word (`my_file_name`) do not start emphasis.
 */
function emphasisEnd(source: string, wrapper: string, start: number): number | null {
  const mark = wrapper[0] ?? '';
  const bodyStart = start + wrapper.length;
  const inWord = (index: number) => mark === '_' && wordCharacter.test(source[index] ?? '');
  if (!/\S/.test(source[bodyStart] ?? '') || inWord(start - 1)) return null;
  let first: number | null = null;
  for (let at = source.indexOf(wrapper, bodyStart + 1); at >= 0;) {
    let runEnd = at + wrapper.length;
    while (source[runEnd] === mark) runEnd += 1;
    if (/\S/.test(source[at - 1] ?? '') && source[at - 1] !== '\\' && !inWord(runEnd)) {
      // A longer run closes something nested first and this with its last marks.
      if (runEnd - at === wrapper.length) return at;
      first ??= runEnd - wrapper.length;
    }
    at = source.indexOf(wrapper, runEnd);
  }
  return first;
}

function decodeEntity(entity: string): string | null {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  };
  const namedValue = /^&([a-z]+);$/i.exec(entity)?.[1];
  if (namedValue) return named[namedValue.toLowerCase()] ?? null;
  const numeric = /^&#(x[\da-f]+|\d+);$/i.exec(entity)?.[1];
  if (!numeric) return null;
  const value = numeric[0]?.toLowerCase() === 'x'
    ? Number.parseInt(numeric.slice(1), 16)
    : Number.parseInt(numeric, 10);
  return Number.isFinite(value) && value > 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : null;
}

function inlineProjection(source: string, depth = 0): VisibleTextProjection | null {
  if (depth > 8) return null;
  const projection: VisibleTextProjection = { text: '', sourceStarts: [0], sourceEnds: [0] };
  let index = 0;
  while (index < source.length) {
    const hardBreak = /^(?: {2,}|\\)(?:\r\n|\r|\n)/.exec(source.slice(index));
    const htmlBreak = /^<br\s*\/?\s*>/i.exec(source.slice(index));
    if (hardBreak || htmlBreak) {
      const length = (hardBreak ?? htmlBreak)?.[0].length ?? 0;
      const next = index + length;
      const boundary = projection.sourceStarts.length - 1;
      projection.sourceStarts[boundary] = next;
      projection.sourceEnds[boundary] = next;
      index = next;
      continue;
    }
    const escaped = /^\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/.exec(source.slice(index));
    if (escaped) {
      appendExactProjection(projection, source, index + 1, index + escaped[0].length);
      index += escaped[0].length;
      continue;
    }

    if (source.startsWith('![', index)) {
      // Images have no textContent in the rendered DOM. Their owning image
      // map is selected separately, so a paragraph projection must not invent
      // a text offset across the hidden alt/source syntax.
      return null;
    }

    const htmlImage = /^<img\b[^>]*>/i.exec(source.slice(index));
    if (htmlImage) {
      // HTML <img> contributes only its alt text to DOM textContent (empty alt
      // contributes nothing). Skip the tag markup so headings like
      // `# <img … /> Title` can project "Title" without inventing source noise.
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(htmlImage[0]);
      const altText = alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? '';
      if (altText) {
        const decoded = altText.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => {
          switch (entity) {
            case '&amp;': return '&';
            case '&lt;': return '<';
            case '&gt;': return '>';
            case '&quot;': return '"';
            case '&apos;': return "'";
            default: return entity;
          }
        });
        appendProjection(projection, decoded, index, index + htmlImage[0].length);
      } else {
        const boundary = projection.sourceStarts.length - 1;
        projection.sourceStarts[boundary] = index + htmlImage[0].length;
        projection.sourceEnds[boundary] = index + htmlImage[0].length;
      }
      index += htmlImage[0].length;
      continue;
    }

    if (source[index] === '[') {
      const labelEnd = source.indexOf('](', index + 1);
      if (labelEnd >= 0) {
        const destinationEnd = source.indexOf(')', labelEnd + 2);
        if (destinationEnd < 0) return null;
        const label = inlineProjection(source.slice(index + 1, labelEnd), depth + 1);
        if (!label) return null;
        appendNestedProjection(projection, label, index + 1);
        index = destinationEnd + 1;
        continue;
      }
    }

    if (source[index] === '`') {
      let runLength = 1;
      while (source[index + runLength] === '`') runLength += 1;
      const fence = '`'.repeat(runLength);
      const end = matchingDelimiter(source, fence, index + runLength);
      if (end === null) return null;
      const body = source.slice(index + runLength, end);
      if (/\r|\n/.test(body)) return null;
      const visible = body.length >= 2 && body.startsWith(' ') && body.endsWith(' ') && /\S/.test(body)
        ? body.slice(1, -1)
        : body;
      const bodyStart = index + runLength + (visible === body ? 0 : 1);
      appendProjection(projection, visible, bodyStart, bodyStart + visible.length);
      index = end + runLength;
      continue;
    }

    const wrapper = source.slice(index).match(/^(\*\*\*|___|\*\*|__|~~|\*|_)/)?.[1];
    if (wrapper) {
      const end = emphasisEnd(source, wrapper, index);
      if (end !== null) {
        const nested = inlineProjection(source.slice(index + wrapper.length, end), depth + 1);
        if (!nested) return null;
        appendNestedProjection(projection, nested, index + wrapper.length);
        index = end + wrapper.length;
        continue;
      }
      // Not emphasis: the whole run is text, so its later characters must not be tried again.
      let runEnd = index + wrapper.length;
      while (source[runEnd] === wrapper[0]) runEnd += 1;
      appendExactProjection(projection, source, index, runEnd);
      index = runEnd;
      continue;
    }

    const htmlTag = /^<(ins|u|sub|sup|mark|strong|b|em|i|del|s|strike|code)\b[^>]*>/i.exec(source.slice(index));
    if (htmlTag) {
      const tag = (htmlTag[1] ?? '').toLowerCase();
      const close = new RegExp(`</${tag}\\s*>`, 'i');
      const bodyStart = index + htmlTag[0].length;
      const closing = close.exec(source.slice(bodyStart));
      if (!closing) return null;
      const nested = inlineProjection(source.slice(bodyStart, bodyStart + closing.index), depth + 1);
      if (!nested) return null;
      appendNestedProjection(projection, nested, bodyStart);
      index = bodyStart + closing.index + closing[0].length;
      continue;
    }

    if (source[index] === '<') {
      const autolink = /^<((?:https?:\/\/|mailto:)[^>]+)>/i.exec(source.slice(index));
      if (autolink) {
        appendExactProjection(projection, source, index + 1, index + autolink[0].length - 1);
        index += autolink[0].length;
        continue;
      }
    }

    const entityMatch = /^&(?:[a-z]+|#x?[\da-f]+);/i.exec(source.slice(index));
    if (entityMatch) {
      const visible = decodeEntity(entityMatch[0]);
      if (!visible) return null;
      appendProjection(projection, visible, index, index + entityMatch[0].length);
      index += entityMatch[0].length;
      continue;
    }

    const codePoint = source.codePointAt(index);
    if (codePoint === undefined) return null;
    const next = index + String.fromCodePoint(codePoint).length;
    appendExactProjection(projection, source, index, next);
    index = next;
  }
  return projection;
}

function structuralPrefixLength(kind: string, markdown: string): number {
  if (kind === 'heading') {
    return /^(?:\s*#{1,6}\s+)/.exec(markdown)?.[0].length ?? 0;
  }
  if (kind === 'list_item' || kind === 'task_item') {
    return /^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/.exec(markdown)?.[0].length ?? 0;
  }
  return 0;
}

/** Source offset of the visible body after heading/list structural syntax. */
export function visualStructuralPrefixLength(kind: string, markdown: string): number {
  return structuralPrefixLength(kind, markdown);
}

function bodyRangeForProjection(kind: string, markdown: string): TextSelection | null {
  if (kind === 'heading') {
    // Keep ATX markers inside the projected body as an invisible prefix so a
    // full visible-text selection still owns `# …` in source (not just the
    // rendered title text after the markers / inline HTML).
    return { from: 0, to: markdown.length };
  }
  if (kind === 'list_item' || kind === 'task_item') {
    return { from: 0, to: markdown.length };
  }
  if (kind === 'table_cell') {
    const first = markdown.search(/\S/);
    if (first < 0) return { from: 0, to: 0 };
    const hasLeadingPipe = markdown[first] === '|';
    const endTrimmed = markdown.trimEnd().length;
    const hasTrailingPipe = endTrimmed > 0 && markdown[endTrimmed - 1] === '|';
    let from = hasLeadingPipe ? first + 1 : 0;
    let to = hasTrailingPipe ? endTrimmed - 1 : markdown.length;
    while (from < to && /\s/.test(markdown[from] ?? '')) from += 1;
    while (to > from && /\s/.test(markdown[to - 1] ?? '')) to -= 1;
    return { from, to };
  }
  if (kind === 'details_summary') {
    const opening = /<summary\b[^>]*>/i.exec(markdown);
    if (!opening) return null;
    const from = opening.index + opening[0].length;
    const closing = /<\/summary\s*>/i.exec(markdown.slice(from));
    return closing ? { from, to: from + closing.index } : null;
  }
  const wrappers: Record<string, string[]> = {
    strong: ['**', '__'], emphasis: ['*', '_'], strikethrough: ['~~'],
    underline: ['<ins>', '<u>'], subscript: ['<sub>'], superscript: ['<sup>'],
    highlight: ['<mark>'], inline_code: ['`'],
  };
  for (const opening of wrappers[kind] ?? []) {
    const closing = opening.startsWith('<') ? opening.replace('<', '</') : opening;
    if (markdown.startsWith(opening) && markdown.endsWith(closing)) {
      return { from: opening.length, to: markdown.length - closing.length };
    }
  }
  if (kind === 'link' && markdown.startsWith('[')) {
    const labelEnd = markdown.indexOf('](');
    if (labelEnd > 0) return { from: 1, to: labelEnd };
  }
  return { from: 0, to: markdown.length };
}

export interface VisibleTextSourceSelectionProjection {
  sourceToVisible(sourceFrom: number, sourceTo: number): TextSelection | null;
  visibleToSource(visibleFrom: number, visibleTo: number): TextSelection | null;
  visibleOffsetToSource(visibleOffset: number): number | null;
  sourceOffsetToVisible(sourceOffset: number): number | null;
}

/**
 * Build the expensive inline projection once for a rendered mapped element.
 * Source-pane selection can change every frame while the mapped Markdown and
 * visible text stay constant, so callers should retain this mapper for the
 * lifetime of that rendered element.
 */
export function createVisibleTextSourceSelectionProjection(
  kind: string,
  markdown: string,
  visibleText: string,
): VisibleTextSourceSelectionProjection {
  const body = bodyRangeForProjection(kind, markdown);
  if (!body || body.from > body.to) {
    return {
      sourceToVisible: () => null,
      visibleToSource: () => null,
      visibleOffsetToSource: () => null,
      sourceOffsetToVisible: () => null,
    };
  }
  const bodySource = markdown.slice(body.from, body.to);
  const structuralPrefix = structuralPrefixLength(kind, bodySource);
  const contentSource = bodySource.slice(structuralPrefix);
  const contentProjection = inlineProjection(contentSource);
  // A rendered task item keeps the space that followed its checkbox as the first visible
  // character once the checkbox itself is gone; the marker already owns that space in source.
  const leadingSpace = kind === 'task_item' && contentProjection && visibleText.startsWith(' ')
    && contentProjection.text === visibleText.slice(1);
  if (!contentProjection || (contentProjection.text !== visibleText && !leadingSpace)) {
    return {
      sourceToVisible: () => null,
      visibleToSource: () => null,
      visibleOffsetToSource: () => null,
      sourceOffsetToVisible: () => null,
    };
  }
  const projection: VisibleTextProjection = {
    text: visibleText,
    sourceStarts: contentProjection.sourceStarts.map((offset) => offset + structuralPrefix),
    sourceEnds: contentProjection.sourceEnds.map((offset) => offset + structuralPrefix),
  };
  if (leadingSpace) {
    projection.sourceStarts.unshift(0);
    projection.sourceEnds.unshift(0);
  }
  // A caret/selection at visible offset 0 owns the structural prefix too
  // (`# `, list markers) so rendered "select all" matches the mapped block.
  if (structuralPrefix > 0) {
    if (projection.sourceStarts.length > 0) projection.sourceStarts[0] = 0;
    if (projection.sourceEnds.length > 0) projection.sourceEnds[0] = 0;
  }

  // `findIndex` was correct but made every drag update scan the entire
  // projected block twice. Keep the first inverse boundary, matching that
  // behavior, while making each source-to-visible lookup O(1).
  const visibleFromBySource = new Map<number, number>();
  const visibleToBySource = new Map<number, number>();
  for (let index = 0; index < projection.text.length + 1; index += 1) {
    const sourceStart = projection.sourceStarts[index];
    const sourceEnd = projection.sourceEnds[index];
    if (sourceStart !== undefined && !visibleFromBySource.has(sourceStart)) {
      visibleFromBySource.set(sourceStart, index);
    }
    if (sourceEnd !== undefined && !visibleToBySource.has(sourceEnd)) {
      visibleToBySource.set(sourceEnd, index);
    }
  }

  return {
    sourceToVisible: (sourceFrom, sourceTo) => {
    if (!Number.isInteger(sourceFrom) || !Number.isInteger(sourceTo) || sourceFrom > sourceTo) return null;
    if (sourceFrom < body.from || sourceTo > body.to) return null;
    const visibleFrom = visibleFromBySource.get(sourceFrom - body.from);
    const visibleTo = visibleToBySource.get(sourceTo - body.from);
    if (visibleFrom === undefined || visibleTo === undefined || visibleFrom >= visibleTo) return null;
    return { from: visibleFrom, to: visibleTo };
    },
    visibleToSource: (visibleFrom, visibleTo) => {
      if (!Number.isInteger(visibleFrom) || !Number.isInteger(visibleTo)
        || visibleFrom < 0 || visibleFrom >= visibleTo || visibleTo > visibleText.length) return null;
      const from = projection.sourceStarts[visibleFrom];
      const to = projection.sourceEnds[visibleTo];
      if (from === undefined || to === undefined || from >= to) return null;
      return { from: body.from + from, to: body.from + to };
    },
    visibleOffsetToSource: (visibleOffset) => {
      if (!Number.isInteger(visibleOffset) || visibleOffset < 0 || visibleOffset > visibleText.length) return null;
      if (visibleOffset === 0) {
        const start = projection.sourceStarts[0];
        return start === undefined ? null : body.from + start;
      }
      const boundary = projection.sourceStarts[visibleOffset];
      return boundary === undefined ? null : body.from + boundary;
    },
    sourceOffsetToVisible: (sourceOffset) => {
      if (!Number.isInteger(sourceOffset) || sourceOffset < body.from || sourceOffset > body.to) return null;
      return visibleFromBySource.get(sourceOffset - body.from) ?? null;
    },
  };
}

/**
 * Project a rendered UTF-16 selection back to the exact source text that
 * produced it. Returns null when the Markdown construct is ambiguous rather
 * than creating a false range through syntax or generated content.
 */
export function visibleTextSourceSelectionInMarkdown(
  kind: string,
  markdown: string,
  visibleText: string,
  visibleFrom: number,
  visibleTo: number,
): TextSelection | null {
  return createVisibleTextSourceSelectionProjection(kind, markdown, visibleText)
    .visibleToSource(visibleFrom, visibleTo);
}

/**
 * Project a source selection back into visible UTF-16 text offsets for one
 * mapped block. This is deliberately exact-or-null: callers may still mark
 * the owning block when Markdown syntax makes a character-level projection
 * ambiguous, but must not invent a visual range.
 */
export function sourceSelectionForVisibleText(
  kind: string,
  markdown: string,
  visibleText: string,
  sourceFrom: number,
  sourceTo: number,
): TextSelection | null {
  return createVisibleTextSourceSelectionProjection(kind, markdown, visibleText)
    .sourceToVisible(sourceFrom, sourceTo);
}

/**
 * Resolve a mapped Rust byte span for a JavaScript editor selection.
 * A source hash is mandatory so a stale asynchronous render cannot patch a newer source.
 */
export function sourceSelectionForSpan(
  source: string,
  sourceMap: SourceMap,
  mapId: string,
  expectedSourceHash: string,
): TextSelection | null {
  if (!sourceMapMatchesHash(sourceMap, expectedSourceHash)) return null;
  const span = spanForId(sourceMap, mapId);
  if (!span || !Number.isInteger(span.sourceByteStart) || !Number.isInteger(span.sourceByteEnd)) return null;
  if (span.sourceByteStart < 0 || span.sourceByteStart > span.sourceByteEnd) return null;
  const index = sourceByteIndexFor(source, sourceMap);
  if (span.sourceByteEnd > index.byteLength) return null;

  const from = indexedByteOffsetToUtf16(index, span.sourceByteStart);
  const to = indexedByteOffsetToUtf16(index, span.sourceByteEnd);
  if (from === null || to === null || from > to) return null;
  return { from, to };
}

/**
 * Resolve every mapped span in one UTF-8 boundary pass.
 *
 * Source maps store byte offsets while browser selections use UTF-16 offsets.
 * Calling `sourceSelectionForSpan` once per span is exact, but each call would
 * walk the source from its beginning. Large documents with many mapped spans
 * therefore turn a source-map lookup into repeated document-sized work. This
 * batch form keeps the same exact-or-null semantics while visiting the source
 * once and resolving all requested byte boundaries together.
 *
 * One keystroke in Split view asks for the same revision several times, so the
 * table is kept with its (never mutated) source map object.
 */
export function sourceSelectionsForSpans(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
): ReadonlyMap<string, TextSelection> {
  const kept = spanSelections.get(sourceMap);
  if (kept && kept.source === source && kept.sourceHash === expectedSourceHash) return kept.selections;
  const selections = computeSpanSelections(source, sourceMap, expectedSourceHash);
  spanSelections.set(sourceMap, { source, sourceHash: expectedSourceHash, selections });
  return selections;
}

const spanSelections = new WeakMap<SourceMap, {
  source: string;
  sourceHash: string;
  selections: ReadonlyMap<string, TextSelection>;
}>();

function computeSpanSelections(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
): ReadonlyMap<string, TextSelection> {
  const selections = new Map<string, TextSelection>();
  if (!sourceMapMatchesHash(sourceMap, expectedSourceHash)) return selections;

  const validSpans = sourceMap.spans.filter((span) =>
    Number.isInteger(span.sourceByteStart)
    && Number.isInteger(span.sourceByteEnd)
    && span.sourceByteStart >= 0
    && span.sourceByteStart <= span.sourceByteEnd,
  );
  if (!validSpans.length) return selections;

  const boundaries = [...new Set(validSpans.flatMap((span) => [span.sourceByteStart, span.sourceByteEnd]))]
    .sort((left, right) => left - right);
  const utf16ByByte = new Map<number, number>();
  let boundaryIndex = 0;
  let byteOffset = 0;
  let utf16Offset = 0;

  const recordBoundary = () => {
    while (boundaryIndex < boundaries.length) {
      const boundary = boundaries[boundaryIndex];
      if (boundary === undefined || boundary !== byteOffset) break;
      utf16ByByte.set(boundary, utf16Offset);
      boundaryIndex += 1;
    }
  };

  for (const codePoint of source) {
    recordBoundary();
    byteOffset += utf8ByteLength(codePoint.codePointAt(0) ?? 0);
    utf16Offset += codePoint.length;
    // A mapped boundary in the middle of a UTF-8 sequence is invalid. Skip
    // it rather than rounding into a different source character.
    while (boundaryIndex < boundaries.length) {
      const boundary = boundaries[boundaryIndex];
      if (boundary === undefined || boundary >= byteOffset) break;
      boundaryIndex += 1;
    }
  }
  recordBoundary();

  validSpans.forEach((span) => {
    const from = utf16ByByte.get(span.sourceByteStart);
    const to = utf16ByByte.get(span.sourceByteEnd);
    if (from !== undefined && to !== undefined && from <= to) {
      selections.set(span.mapId, { from, to });
    }
  });
  return selections;
}

function lineStartsInBytes(source: string): number[] {
  const starts = [0];
  const bytes = encoder.encode(source);
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === 13 && bytes[index + 1] === 10) {
      index += 1;
      starts.push(index + 1);
    } else if (bytes[index] === 10 || bytes[index] === 13) {
      starts.push(index + 1);
    }
  }
  return starts;
}

/** Convert Comrak's 1-based, inclusive-end sourcepos text to byte offsets. */
export function sourcePositionToByteRange(
  source: string,
  value: string,
  cachedLineStarts?: readonly number[],
  cachedSourceBytes?: number,
): [number, number] | null {
  const match = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  const startLine = Number(match[1]);
  const startColumn = Number(match[2]);
  const endLine = Number(match[3]);
  const endColumn = Number(match[4]);
  if (![startLine, startColumn, endLine, endColumn].every(Number.isInteger)
    || startLine < 1 || startColumn < 1 || endLine < startLine || endColumn < 1) {
    return null;
  }
  const starts = cachedLineStarts ?? lineStartsInBytes(source);
  const start = starts[startLine - 1];
  const endLineStart = starts[endLine - 1];
  if (start === undefined || endLineStart === undefined) return null;
  const end = endLineStart + endColumn;
  const sourceBytes = cachedSourceBytes ?? encoder.encode(source).byteLength;
  if (start + startColumn - 1 > sourceBytes || end > sourceBytes) return null;
  return [start + startColumn - 1, end];
}

function preferredKindForElement(element: Element): string | null {
  switch (element.tagName.toLowerCase()) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
    case 'p': return 'paragraph';
    case 'pre': return 'code_block';
    case 'details': return 'details';
    case 'blockquote': return 'blockquote';
    case 'ul': case 'ol': return 'list';
    case 'li': return element.classList.contains('task-list-item') ? 'task_item' : 'list_item';
    case 'table': return 'table';
    case 'tr': return 'table_row';
    case 'td': case 'th': return 'table_cell';
    case 'hr': return 'thematic_break';
    case 'img': return 'image';
    case 'a': return 'link';
    case 'strong': case 'b': return 'strong';
    case 'em': case 'i': return 'emphasis';
    case 'del': case 's': return 'strikethrough';
    case 'ins': case 'u': return 'underline';
    case 'sub': return 'subscript';
    case 'sup': return 'superscript';
    case 'mark': return 'highlight';
    case 'code': return element.parentElement?.tagName.toLowerCase() === 'pre' ? null : 'inline_code';
    default: return null;
  }
}

type RawHtmlElementDescriptor = {
  mapId: string;
  kind: string;
  parentMapId: string;
  parentKind: string;
  tag: 'a' | 'img' | 'video' | 'iframe' | 'source';
  value: string;
};

function sourceSliceForMappedSpan(source: string, span: MappedSpan): string | null {
  const from = utf8ByteOffsetToUtf16(source, span.sourceByteStart);
  const to = utf8ByteOffsetToUtf16(source, span.sourceByteEnd);
  if (from === null || to === null || from > to) return null;
  return source.slice(from, to);
}

function mappedElementDescriptors(source: string, sourceMap: SourceMap): RawHtmlElementDescriptor[] {
  return mappedHtmlElementDescriptors(source, sourceMap);
}

function lowerBound(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if ((values[middle] ?? Number.POSITIVE_INFINITY) < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Associate sanitized DOM nodes with fresh IDs from the trusted source map.
 * `data-sourcepos` is only a lookup hint; no user-provided ID is accepted.
 */
export function attachSourceMapIds(host: ParentNode, source: string, sourceMap: SourceMap): number {
  return runSteps(attachSourceMapIdsSteps(host, source, sourceMap));
}

/** Cooperative pacing for `attachSourceMapIdsAsync`. */
export type AttachPace = Pace;

/**
 * Same binding as `attachSourceMapIds`, run in time slices so a document with
 * tens of thousands of mapped nodes never holds the main thread for one long
 * task. Both entry points drive the same generator, so there is one algorithm.
 */
export async function attachSourceMapIdsAsync(
  host: ParentNode,
  source: string,
  sourceMap: SourceMap,
  pace: AttachPace,
): Promise<number> {
  return (await runStepsSliced(attachSourceMapIdsSteps(host, source, sourceMap), pace)) ?? 0;
}

/**
 * Every descendant of `host` matching `selector`, in document order, gathered
 * one top-level child (block or chunk wrapper) at a time with a yield point
 * after each: one `querySelectorAll` over a million-node tree is a long task.
 */
function* collectDescendants(host: ParentNode, selector: string): Steps<HTMLElement[]> {
  const found: HTMLElement[] = [];
  for (const child of [...host.children]) {
    if (child.matches(selector)) found.push(child as HTMLElement);
    for (const element of child.querySelectorAll<HTMLElement>(selector)) found.push(element);
    yield;
  }
  return found;
}

function* attachSourceMapIdsSteps(host: ParentNode, source: string, sourceMap: SourceMap): Steps<number> {
  const finishMapping = performanceSpan('source-map.attach', {
    sourceBytes: source.length,
    mappedSpans: spanTableFor(sourceMap).length,
  });
  // Never honor a data-map-id that arrived in user-authored HTML.
  for (const element of yield* collectDescendants(host, '[data-map-id]')) element.removeAttribute('data-map-id');
  // Typed-array tables answer range/id/kind queries on demand, so only the
  // spans this render actually binds are ever materialised as objects.
  const table = spanTableFor(sourceMap);
  const sourceLineStarts = lineStartsInBytes(source);
  const sourceBytes = encoder.encode(source).byteLength;
  const used = new Set<string>();
  let attached = 0;

  // Bind raw HTML anchors/images before the Markdown link/image fallback.
  // The descriptor stream contains both forms in source order, preventing a
  // README containing mixed `<img>` and `![alt](...)` syntax from assigning
  // the first DOM image to the wrong source object.
  const mappedDescriptors = mappedElementDescriptors(source, sourceMap);
  const descriptorIndicesByKey = new Map<string, number[]>();
  const descriptorIndicesByTag = new Map<RawHtmlElementDescriptor['tag'], number[]>();
  mappedDescriptors.forEach((descriptor, index) => {
    const key = `${descriptor.tag}:${descriptor.value}`;
    const exact = descriptorIndicesByKey.get(key) ?? [];
    exact.push(index);
    descriptorIndicesByKey.set(key, exact);
    const byTag = descriptorIndicesByTag.get(descriptor.tag) ?? [];
    byTag.push(index);
    descriptorIndicesByTag.set(descriptor.tag, byTag);
  });
  const rawElementValue = (element: HTMLElement, tag: RawHtmlElementDescriptor['tag']) =>
    normalizeMarkupAttribute(tag === 'a'
      ? (element.getAttribute('href') ?? '')
      : (element.dataset.source ?? element.dataset.mediaSrc ?? element.getAttribute('src') ?? ''));
  const rawElements = (yield* collectDescendants(host, 'a[href], img[src], img[data-media-src], video[src], video[data-media-src], iframe[src], iframe[data-media-src], video > source[src], video > source[data-media-src]'))
    .filter((element) => !element.dataset.mapId);
  let descriptorCursor = 0;
  for (const element of rawElements) {
    const tag = element.tagName.toLowerCase() as RawHtmlElementDescriptor['tag'];
    const value = rawElementValue(element, tag);
    if (!value) continue;
    const exactCandidates = descriptorIndicesByKey.get(`${tag}:${value}`) ?? [];
    const exactPosition = lowerBound(exactCandidates, descriptorCursor);
    const exactIndex = exactCandidates[exactPosition] ?? -1;
    // The renderer itself writes in-document anchors (heading permalinks, footnote references and
    // back-references). With no source link carrying that exact target they are not authored links, and
    // the loose per-tag fallback below would hand each one the next Markdown link's span, so every later
    // link in the document would drift by one.
    if (tag === 'a' && value.startsWith('#') && exactIndex < 0) continue;
    const fallbackCandidates = descriptorIndicesByTag.get(tag) ?? [];
    const fallbackPosition = lowerBound(fallbackCandidates, descriptorCursor);
    const fallbackIndex = exactIndex >= 0
      ? exactIndex
      : (fallbackCandidates[fallbackPosition] ?? -1);
    if (fallbackIndex < 0) continue;
    const descriptor = mappedDescriptors[fallbackIndex];
    if (!descriptor) continue;
    const visualElement = tag === 'source'
      ? element.closest<HTMLElement>('video') ?? element
      : element;
    element.dataset.mapId = descriptor.mapId;
    element.dataset.mapKind = descriptor.kind;
    if (!visualElement.dataset.mapId) {
      visualElement.dataset.mapId = descriptor.mapId;
      visualElement.dataset.mapKind = descriptor.kind;
    }
    // Raw HTML has no Comrak sourcepos on its rendered container. Attach the
    // parent block span to the direct rendered block owner so hovering or
    // selecting an image/link also outlines the surrounding visual section.
    // Never promote html_inline parents onto headings/paragraphs: that would
    // temporarily steal the ATX/block map id and leave `# ` out of selections.
    let owner = visualElement.parentElement;
    while (owner && owner !== host && owner.parentElement !== host) owner = owner.parentElement;
    if (owner && owner !== host && !owner.dataset.mapId
      && descriptor.parentKind !== 'html_inline') {
      owner.dataset.mapId = descriptor.parentMapId;
      owner.dataset.mapKind = descriptor.parentKind;
    }
    used.add(descriptor.mapId);
    descriptorCursor = fallbackIndex + 1;
    attached += 1;
    yield;
  }

  const nodes = yield* collectDescendants(host, '[data-sourcepos]');
  for (const element of nodes) {
    const position = element.getAttribute('data-sourcepos');
    if (!position) continue;
    const range = sourcePositionToByteRange(source, position, sourceLineStarts, sourceBytes);
    if (!range) continue;
    const preferredKind = preferredKindForElement(element);
    const candidates = spansAtRange(table, range[0], range[1]);
    const span = candidates.find((candidate) => !used.has(candidate.mapId)
      && (!preferredKind || candidate.kind === preferredKind))
      ?? candidates.find((candidate) => !used.has(candidate.mapId));
    if (!span) continue;
    element.dataset.mapId = span.mapId;
    element.dataset.mapKind = span.kind;
    used.add(span.mapId);
    attached += 1;
    yield;
  }

  // Comrak deliberately omits inline sourcepos from HTML. A document-wide
  // AST/DOM index is not enough here: one generated inline node can be
  // inserted, sanitized, or omitted inside a different paragraph and steal a
  // map ID from an otherwise identical sibling. Resolve fallback candidates
  // within their nearest mapped block owner first, then use global order only
  // when both sides genuinely have no owner.
  const mappedBlockKinds = new Set([
    'heading', 'paragraph', 'list_item', 'task_item', 'blockquote', 'code_block',
    'table', 'table_row', 'table_cell', 'details', 'html_block', 'html_inline',
  ]);
  // Inline source positions are not emitted by Comrak's HTML formatter, so
  // associate the remaining generated semantic elements by trusted AST/DOM
  // order. The map span kind is authoritative; HTML tag names are only the
  // safe, generated shape used to find the corresponding element.
  const generatedSelectors: [string, string][] = [
    ['link', 'a[href]'],
    ['image', 'img[src], img[data-media-src]'],
    ['strong', 'strong, b'],
    ['emphasis', 'em, i'],
    ['strikethrough', 'del, s'],
    ['underline', 'ins, u'],
    ['subscript', 'sub'],
    ['superscript', 'sup'],
    ['highlight', 'mark'],
    ['inline_code', ':not(pre) > code'],
  ];
  // Each query below walks the whole page on every edit, so kinds with no
  // unbound span, which could never bind anything, are dropped up front.
  const pending = generatedSelectors.filter(([kind]) =>
    table.indicesOfKind(kind).some((index) => !used.has(table.idAt(index))));
  const ownerElements = pending.length
    ? yield* collectDescendants(host, '[data-map-id][data-map-kind]')
    : [];
  const unsortedOwners: { mapId: string; sourceByteStart: number; sourceByteEnd: number }[] = [];
  for (const [position, element] of ownerElements.entries()) {
    const mapId = element.dataset.mapId;
    const kind = element.dataset.mapKind;
    const span = mapId ? mappedSpanForId(sourceMap, mapId) : null;
    if (mapId && kind && mappedBlockKinds.has(kind) && span) {
      unsortedOwners.push({ mapId, sourceByteStart: span.sourceByteStart, sourceByteEnd: span.sourceByteEnd });
    }
    if ((position & 1023) === 1023) yield;
  }
  const mappedBlockOwners = yield* sortInSlices(
    unsortedOwners,
    (left, right) => left.sourceByteStart - right.sourceByteStart || right.sourceByteEnd - left.sourceByteEnd,
  );
  const mappedBlockPrefixMaxEnd: number[] = [];
  let mappedBlockMaxEnd = -1;
  mappedBlockOwners.forEach((owner, index) => {
    mappedBlockMaxEnd = Math.max(mappedBlockMaxEnd, owner.sourceByteEnd);
    mappedBlockPrefixMaxEnd[index] = mappedBlockMaxEnd;
  });
  const ownerForElement = (element: Element): string | null => {
    let current: Element | null = element;
    while (current && current !== host) {
      const candidate = current as HTMLElement;
      if (candidate.dataset.mapId && mappedBlockKinds.has(candidate.dataset.mapKind ?? '')) {
        return candidate.dataset.mapId;
      }
      current = current.parentElement;
    }
    return null;
  };
  const ownerForSpan = (span: MappedSpan): string | null => {
    let best: { mapId: string; length: number } | null = null;
    let low = 0;
    let high = mappedBlockOwners.length;
    // Skip the disjoint prefix using the same prefix-maximum technique as
    // the source-selection index. Inline attachment is on the render path;
    // it must stay bounded for documents with thousands of mapped blocks.
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if ((mappedBlockPrefixMaxEnd[middle] ?? -1) > span.sourceByteStart) high = middle;
      else low = middle + 1;
    }
    const firstPotentialOwner = low;
    low = firstPotentialOwner;
    high = mappedBlockOwners.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if ((mappedBlockOwners[middle]?.sourceByteStart ?? Number.POSITIVE_INFINITY) <= span.sourceByteStart) low = middle + 1;
      else high = middle;
    }
    for (let index = firstPotentialOwner; index < low; index += 1) {
      const owner = mappedBlockOwners[index];
      if (!owner || owner.sourceByteEnd < span.sourceByteEnd) continue;
      const length = owner.sourceByteEnd - owner.sourceByteStart;
      if (!best || length < best.length) best = { mapId: owner.mapId, length };
    }
    return best?.mapId ?? null;
  };
  const assignGeneratedByOwner = function* (kind: string, selector: string): Generator<void, void, void> {
    const remaining = spansOfKind(table, kind).filter((span) => !used.has(span.mapId));
    yield;
    const elements = (yield* collectDescendants(host, selector))
      .filter((element) => !element.dataset.mapId);
    const spansByOwner = new Map<string, MappedSpan[]>();
    const elementsByOwner = new Map<string, HTMLElement[]>();
    const groupKey = (owner: string | null) => owner ?? '';
    for (const span of remaining) {
      const owner = groupKey(ownerForSpan(span));
      const group = spansByOwner.get(owner) ?? [];
      group.push(span);
      spansByOwner.set(owner, group);
      yield;
    }
    for (const element of elements) {
      const owner = groupKey(ownerForElement(element));
      const group = elementsByOwner.get(owner) ?? [];
      group.push(element);
      elementsByOwner.set(owner, group);
      yield;
    }
    const owners = new Set([...spansByOwner.keys(), ...elementsByOwner.keys()]);
    for (const owner of owners) {
      const spans = (spansByOwner.get(owner) ?? [])
        .slice()
        .sort((left, right) => left.sourceByteStart - right.sourceByteStart || left.sourceByteEnd - right.sourceByteEnd);
      const candidates = elementsByOwner.get(owner) ?? [];
      const count = Math.min(spans.length, candidates.length);
      for (let index = 0; index < count; index += 1) {
        const element = candidates[index];
        const span = spans[index];
        if (!element || !span) continue;
        element.dataset.mapId = span.mapId;
        element.dataset.mapKind = span.kind;
        used.add(span.mapId);
        attached += 1;
      }
      yield;
    }
  };

  // Links and images bind before `details`, the other inline kinds after it.
  const isLinkOrImage = ([kind]: [string, string]) => kind === 'link' || kind === 'image';
  for (const [kind, selector] of pending.filter(isLinkOrImage)) {
    yield* assignGeneratedByOwner(kind, selector);
  }

  // Comrak intentionally does not add sourcepos to raw HTML blocks. Bind the
  // safe details representation by trusted source-map/DOM order instead of
  // trusting attributes from user-authored HTML.
  for (const kind of ['details']) {
    const remaining = spansOfKind(table, kind).filter((span) => !used.has(span.mapId));
    if (!remaining.length) continue;
    const elements = (yield* collectDescendants(host, 'details'))
      .filter((element) => !element.dataset.mapId);
    for (const [index, element] of elements.entries()) {
      const span = remaining[index];
      if (!span) continue;
      element.dataset.mapId = span.mapId;
      element.dataset.mapKind = span.kind;
      used.add(span.mapId);
      attached += 1;
      yield;
    }
  }

  for (const [kind, selector] of pending.filter((entry) => !isLinkOrImage(entry))) {
    yield* assignGeneratedByOwner(kind, selector);
  }

  for (const image of (yield* collectDescendants(host, 'img[data-map-id]')) as HTMLImageElement[]) {
    const span = mappedSpanForId(sourceMap, image.dataset.mapId ?? '');
    const literal = span ? sourceSliceForMappedSpan(source, span) : null;
    if (literal) image.dataset.markdownSource = literal;
    yield;
  }
  finishMapping();
  return attached;
}
