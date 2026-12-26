
import {
  initialContentRevision,
  invalidSourceMap,
} from './document-revision';
import type { OpenedDocument, RenderedSource } from './types';

export interface DocumentTabRevision extends Pick<
  OpenedDocument,
  'source' | 'sourceMap'
> {
  savedSource: string;
  renderedSource: string;
  contentRevision: number;
  renderedRevision: number;
}

export interface TabSourceUpdateOptions {
  preserveRenderedMap?: boolean;
}

export function openTabRevision(document: Pick<OpenedDocument, 'source' | 'sourceMap'>): Pick<
  DocumentTabRevision,
  'renderedSource' | 'contentRevision' | 'renderedRevision'
> {
  return initialContentRevision(document.source, document.sourceMap);
}

/** Apply one authoritative source change to a tab's revision tuple. */
export function applyTabSourceUpdate<T extends DocumentTabRevision>(
  tab: T,
  nextSource: string,
  options?: TabSourceUpdateOptions,
): T {
  const contentRevision = tab.contentRevision + 1;
  const keepingMap = options?.preserveRenderedMap === true && tab.sourceMap.version === 1;
  const syncedWithRendered = keepingMap && nextSource === tab.renderedSource;
  return {
    ...tab,
    source: nextSource,
    contentRevision,
    sourceMap: keepingMap ? tab.sourceMap : invalidSourceMap(),
    renderedRevision: syncedWithRendered ? contentRevision : tab.renderedRevision,
  };
}

export function tabDirtyAfterSourceChange(tab: DocumentTabRevision, nextSource: string): boolean {
  return nextSource !== tab.savedSource;
}

/** Merge a completed render into the tab revision tuple. */
export function applyTabRenderCompletion<T extends DocumentTabRevision>(
  tab: T,
  rendered: RenderedSource,
  renderedSource: string,
): T & RenderedSource {
  return {
    ...tab,
    ...rendered,
    renderedSource,
    renderedRevision: tab.contentRevision,
  };
}

/** Restore a cached render snapshot during undo/redo without a network round-trip. */
export function applyTabRenderedSnapshot<T extends DocumentTabRevision>(
  tab: T,
  snapshot: RenderedSource & { source: string },
): T & RenderedSource & { source: string } {
  return {
    ...tab,
    ...snapshot,
    renderedSource: snapshot.source,
    renderedRevision: tab.contentRevision,
  };
}

export function shouldClearPaneSelectionOnSourceUpdate(options?: TabSourceUpdateOptions): boolean {
  return options?.preserveRenderedMap !== true;
}
