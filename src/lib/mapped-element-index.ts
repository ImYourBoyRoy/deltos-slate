// ./src/lib/mapped-element-index.ts
// The rendered-DOM side of the source-map index: which elements carry which
// map id, and the length-sorted / interval-indexed selection entries over
// them. Built once per mounted revision. For documents with tens of thousands
// of mapped nodes the build is expressed as a generator so it can run in time
// slices (`runStepsSliced`) instead of one long task; `runSteps` gives the
// identical result synchronously.
import { runSteps, runStepsSliced, sortInSlices, type Pace, type Steps } from './cooperative';
import { contentElementForMappedElements, ownerElementForMappedElements } from './markdown-view-dom';
import {
  buildSourceIntervalIndexSteps,
  buildSourceSelectionIndexSteps,
  type SourceIntervalIndex,
  type SourceSelectionEntry,
  type SourceSelectionIndex,
} from './source-selection-index';
import type { MappedSpan, SourceMap } from './types';

export type MappedSelectionEntry = SourceSelectionEntry & { element: HTMLElement; ownerElement: HTMLElement };

export interface MappedElementIndex {
  /** Every element carrying a map id, grouped by id, in document order. */
  elements: Map<string, HTMLElement[]>;
  spans: ReadonlyMap<string, MappedSpan>;
  selection: SourceSelectionIndex;
  entries: MappedSelectionEntry[];
  interval: SourceIntervalIndex<MappedSelectionEntry>;
}

const STEP_ENTRIES = 2048;

/**
 * Mapped elements of one rendered root, one top-level child (a block or a
 * chunk wrapper) at a time with a yield point after each.
 */
function* collectMappedElements(root: ParentNode): Steps<Map<string, HTMLElement[]>> {
  const elements = new Map<string, HTMLElement[]>();
  const add = (element: HTMLElement) => {
    const mapId = element.dataset.mapId;
    if (!mapId) return;
    const group = elements.get(mapId);
    if (group) group.push(element);
    else elements.set(mapId, [element]);
  };
  for (const child of [...root.children]) {
    if (child instanceof HTMLElement && child.dataset.mapId) add(child);
    for (const element of child.querySelectorAll<HTMLElement>('[data-map-id]')) add(element);
    yield;
  }
  return elements;
}

export function* mappedElementIndexSteps(
  root: ParentNode,
  source: string,
  sourceMap: SourceMap,
): Steps<MappedElementIndex> {
  const selection = yield* buildSourceSelectionIndexSteps(source, sourceMap, sourceMap.sourceHash);
  const elements = yield* collectMappedElements(root);
  const unsorted: MappedSelectionEntry[] = [];
  let visited = 0;
  for (const [mapId, group] of elements) {
    const span = selection.spansByMapId.get(mapId);
    const range = selection.byMapId.get(mapId);
    if (span && range) {
      const element = contentElementForMappedElements(group, span.kind);
      const ownerElement = ownerElementForMappedElements(group, span.kind);
      if (element && ownerElement) {
        unsorted.push({ mapId, kind: span.kind, selection: range, spanLength: range.to - range.from, element, ownerElement });
      }
    }
    if (++visited % STEP_ENTRIES === 0) yield;
  }
  const entries = yield* sortInSlices(unsorted, (left, right) => left.spanLength - right.spanLength);
  const interval = yield* buildSourceIntervalIndexSteps(entries);
  return { elements, spans: selection.spansByMapId, selection, entries, interval };
}

export function buildMappedElementIndex(root: ParentNode, source: string, sourceMap: SourceMap): MappedElementIndex {
  return runSteps(mappedElementIndexSteps(root, source, sourceMap));
}

/** Time-sliced build; resolves `undefined` when `isCurrent` turns false while yielded. */
export function buildMappedElementIndexAsync(
  root: ParentNode,
  source: string,
  sourceMap: SourceMap,
  pace: Pace,
  isCurrent?: () => boolean,
): Promise<MappedElementIndex | undefined> {
  return runStepsSliced(mappedElementIndexSteps(root, source, sourceMap), pace, isCurrent);
}
