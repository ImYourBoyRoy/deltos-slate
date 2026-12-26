import { sourceMapMatchesHash } from './source-map';
import type { TextSelection } from './formatting';
import type { MappedSpan, SourceMap } from './types';
import { runSteps, runStepsSliced, sortInSlices, type Pace, type Steps } from './cooperative';
import { augmentSourceSelectionIndexWithHtmlSubSpansSteps } from './html-sub-spans';
import { spanTableFor } from './span-table';

/** Spans (or characters, for the source scan) processed between yield points. */
const STEP_SPANS = 2048;
const STEP_CHARACTERS = 1 << 16;

export interface SourceRangeEntry {
  selection: TextSelection;
}

export interface SourceIntervalIndex<T extends SourceRangeEntry> {
  /** Entries sorted by source start, then by descending end. */
  entries: readonly T[];
  /** Maximum source end at or before each sorted entry. */
  prefixMaxTo: readonly number[];
}

/**
 * Build the immutable interval index used by high-frequency source-selection
 * queries. Rendering already creates the mapped selection entries, so sort
 * once per trusted render rather than sorting every pointer/selection event.
 */
export function buildSourceIntervalIndex<T extends SourceRangeEntry>(
  entries: readonly T[],
): SourceIntervalIndex<T> {
  return runSteps(buildSourceIntervalIndexSteps(entries));
}

const compareIntervals = <T extends SourceRangeEntry>(left: T, right: T) =>
  left.selection.from - right.selection.from || right.selection.to - left.selection.to;

/** Same index, built with yield points (sliced merge sort + prefix scan). */
export function* buildSourceIntervalIndexSteps<T extends SourceRangeEntry>(
  entries: readonly T[],
): Steps<SourceIntervalIndex<T>> {
  const sorted = yield* sortInSlices(entries, compareIntervals);
  const prefixMaxTo = new Array<number>(sorted.length);
  let furthestTo = -1;
  for (let index = 0; index < sorted.length; index += 1) {
    furthestTo = Math.max(furthestTo, sorted[index]?.selection.to ?? -1);
    prefixMaxTo[index] = furthestTo;
    if ((index & (STEP_SPANS * 4 - 1)) === STEP_SPANS * 4 - 1) yield;
  }
  return { entries: sorted, prefixMaxTo };
}

export function buildSourceIntervalIndexAsync<T extends SourceRangeEntry>(
  entries: readonly T[],
  pace: Pace,
  isCurrent?: () => boolean,
): Promise<SourceIntervalIndex<T> | undefined> {
  return runStepsSliced(buildSourceIntervalIndexSteps(entries), pace, isCurrent);
}

function firstPotentialOverlap<T extends SourceRangeEntry>(
  index: SourceIntervalIndex<T>,
  sourceFrom: number,
): number {
  let low = 0;
  let high = index.entries.length;
  // Prefix maxima are non-decreasing: everything before this boundary ends
  // before the query. Retain earlier enclosing ranges when nesting exists.
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if ((index.prefixMaxTo[middle] ?? -1) > sourceFrom) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Return maximal mapped owners that overlap a source selection.
 *
 * The previous implementation filtered and re-sorted every mapped span on
 * each source selection change. Binary search skips disjoint prefixes; nested
 * enclosing ranges can still require scanning intervening candidates.
 * The result preserves the old behavior:
 * nested spans are collapsed to their outermost owners while crossing or
 * duplicate ranges remain visible.
 */
export function querySourceIntervalOwners<T extends SourceRangeEntry>(
  index: SourceIntervalIndex<T>,
  selection: TextSelection,
): T[] {
  if (!Number.isInteger(selection.from) || !Number.isInteger(selection.to)
    || selection.from < 0 || selection.to <= selection.from) return [];
  const start = firstPotentialOverlap(index, selection.from);
  const owners: T[] = [];
  let furthestTo = -1;
  let furthestFrom = -1;
  for (let position = start; position < index.entries.length; position += 1) {
    const candidate = index.entries[position];
    if (candidate === undefined) break;
    if (candidate.selection.from >= selection.to) break;
    if (candidate.selection.to <= selection.from) continue;
    if (candidate.selection.to > furthestTo) {
      owners.push(candidate);
      furthestTo = candidate.selection.to;
      furthestFrom = candidate.selection.from;
    } else if (candidate.selection.to === furthestTo && candidate.selection.from === furthestFrom) {
      owners.push(candidate);
    }
  }
  return owners;
}

/**
 * Return every mapped entry that overlaps a source selection. This is used
 * for cross-pane selection projection where nested inline objects (for
 * example an image inside a link inside an HTML paragraph) must remain
 * visible rather than collapsing to one outer owner.
 */
export function querySourceIntervalEntries<T extends SourceRangeEntry>(
  index: SourceIntervalIndex<T>,
  selection: TextSelection,
): T[] {
  if (!Number.isInteger(selection.from) || !Number.isInteger(selection.to)
    || selection.from < 0 || selection.to <= selection.from) return [];
  const start = firstPotentialOverlap(index, selection.from);
  const matches: T[] = [];
  for (let position = start; position < index.entries.length; position += 1) {
    const candidate = index.entries[position];
    if (candidate === undefined) break;
    if (candidate.selection.from >= selection.to) break;
    if (candidate.selection.to > selection.from) matches.push(candidate);
  }
  return matches;
}

export interface SourceSelectionEntry {
  mapId: string;
  kind: MappedSpan['kind'];
  selection: TextSelection;
  spanLength: number;
}

export interface SourceSelectionIndex {
  byMapId: ReadonlyMap<string, TextSelection>;
  spansByMapId: ReadonlyMap<string, MappedSpan>;
  byKind: ReadonlyMap<MappedSpan['kind'], readonly MappedSpan[]>;
  entries: readonly SourceSelectionEntry[];
  /** The subset used by source hover/Find resolution, already length-sorted. */
  visualEntries: readonly SourceSelectionEntry[];
  /** Interval query structure for cross-block source selections. */
  visualIntervalIndex: SourceIntervalIndex<SourceSelectionEntry>;
}

export const visualSourceSelectionKinds = new Set<MappedSpan['kind']>([
  'heading', 'paragraph', 'list', 'list_item', 'task_item', 'blockquote', 'alert',
  'code_block', 'table', 'html_layout_table', 'html_block', 'html_link', 'html_image', 'html_video', 'html_iframe',
  'image', 'link', 'math', 'thematic_break', 'details', 'strong', 'emphasis', 'strikethrough',
  'underline', 'subscript', 'superscript', 'highlight', 'inline_code',
]);

function utf8ByteLength(character: string): number {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) return 0;
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function* utf16OffsetsAtRequestedByteBoundaries(source: string, requested: Set<number>): Steps<Map<number, number>> {
  const offsets = new Map<number, number>();
  if (requested.has(0)) offsets.set(0, 0);
  if (requested.size === 0 || (requested.size === 1 && requested.has(0))) return offsets;

  let greatestRequested = 0;
  requested.forEach((offset) => {
    if (offset > greatestRequested) greatestRequested = offset;
  });
  let byteOffset = 0;
  let utf16Offset = 0;
  let sinceYield = 0;
  for (const character of source) {
    byteOffset += utf8ByteLength(character);
    utf16Offset += character.length;
    if (requested.has(byteOffset)) offsets.set(byteOffset, utf16Offset);
    if (byteOffset >= greatestRequested) break;
    if (++sinceYield === STEP_CHARACTERS) {
      sinceYield = 0;
      yield;
    }
  }
  return offsets;
}

/**
 * Convert every mapped span once for a rendered source revision. Selection
 * events can then use O(1) map lookups instead of re-encoding the whole source
 * for every candidate span.
 */
export function buildSourceSelectionIndex(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
): SourceSelectionIndex {
  return runSteps(buildSourceSelectionIndexSteps(source, sourceMap, expectedSourceHash));
}

/** Time-sliced build: resolves `undefined` if `isCurrent` turns false while yielded. */
export function buildSourceSelectionIndexAsync(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
  pace: Pace,
  isCurrent?: () => boolean,
): Promise<SourceSelectionIndex | undefined> {
  return runStepsSliced(buildSourceSelectionIndexSteps(source, sourceMap, expectedSourceHash), pace, isCurrent);
}

/** The shell and the rendered pane both need the index of a revision; the second one reuses the first's. */
const builtIndexes = new WeakMap<SourceMap, { source: string; sourceHash: string; index: SourceSelectionIndex }>();

export function* buildSourceSelectionIndexSteps(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
): Steps<SourceSelectionIndex> {
  const kept = builtIndexes.get(sourceMap);
  if (kept && kept.source === source && kept.sourceHash === expectedSourceHash) return kept.index;
  const index = yield* computeSourceSelectionIndexSteps(source, sourceMap, expectedSourceHash);
  builtIndexes.set(sourceMap, { source, sourceHash: expectedSourceHash, index });
  return index;
}

function* computeSourceSelectionIndexSteps(
  source: string,
  sourceMap: SourceMap,
  expectedSourceHash: string,
): Steps<SourceSelectionIndex> {
  const byMapId = new Map<string, TextSelection>();
  const spansByMapId = new Map<string, MappedSpan>();
  const byKind = new Map<MappedSpan['kind'], MappedSpan[]>();
  const table = spanTableFor(sourceMap);
  const spanCount = table.length;
  for (let index = 0; index < spanCount; index += 1) {
    const span = table.spanAt(index);
    if (!spansByMapId.has(span.mapId)) spansByMapId.set(span.mapId, span);
    const spans = byKind.get(span.kind) ?? [];
    spans.push(span);
    byKind.set(span.kind, spans);
    if ((index & (STEP_SPANS - 1)) === STEP_SPANS - 1) yield;
  }
  if (!sourceMapMatchesHash(sourceMap, expectedSourceHash)) {
    return {
      byMapId,
      spansByMapId,
      byKind,
      entries: [],
      visualEntries: [],
      visualIntervalIndex: buildSourceIntervalIndex([]),
    };
  }

  const requested = new Set<number>();
  for (let index = 0; index < spanCount; index += 1) {
    const start = table.startAt(index);
    const end = table.endAt(index);
    if (Number.isInteger(start) && start >= 0) requested.add(start);
    if (Number.isInteger(end) && end >= 0) requested.add(end);
    if ((index & (STEP_SPANS - 1)) === STEP_SPANS - 1) yield;
  }
  const offsets = yield* utf16OffsetsAtRequestedByteBoundaries(source, requested);
  const entries: SourceSelectionEntry[] = [];

  for (let index = 0; index < spanCount; index += 1) {
    const mapId = table.idAt(index);
    if (byMapId.has(mapId)) continue;
    const from = offsets.get(table.startAt(index));
    const to = offsets.get(table.endAt(index));
    if (from === undefined || to === undefined || from > to) continue;
    const selection = { from, to };
    byMapId.set(mapId, selection);
    entries.push({
      mapId,
      kind: table.kindAt(index),
      selection,
      spanLength: to - from,
    });
    if ((index & (STEP_SPANS - 1)) === STEP_SPANS - 1) yield;
  }

  yield* augmentSourceSelectionIndexWithHtmlSubSpansSteps(source, sourceMap, byMapId, spansByMapId, entries);

  const sortedEntries = yield* sortInSlices(entries, (left, right) => left.spanLength - right.spanLength);
  const visualEntries: SourceSelectionEntry[] = [];
  for (const [position, entry] of sortedEntries.entries()) {
    if (visualSourceSelectionKinds.has(entry.kind)) visualEntries.push(entry);
    if ((position & (STEP_SPANS * 4 - 1)) === STEP_SPANS * 4 - 1) yield;
  }
  return {
    byMapId,
    spansByMapId,
    byKind,
    entries: sortedEntries,
    visualEntries,
    visualIntervalIndex: yield* buildSourceIntervalIndexSteps(visualEntries),
  };
}
