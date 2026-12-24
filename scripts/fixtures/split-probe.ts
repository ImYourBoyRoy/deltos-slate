/**
 * In-page measurement helper for the Split view gates: where each pane is in the document, expressed
 * through the app's own source-map code so the browser gates compare panes in source lines, not pixels.
 */
import { buildSourceSelectionIndex } from '../../src/lib/source-selection-index';
import { renderedTopPosition } from '../../src/lib/split-scroll-link';
import { sourceViewport } from '../../src/lib/source-viewport';
import type { SourceMap } from '../../src/lib/types';

export interface ProbeDocument {
  source: string;
  sourceMap: SourceMap;
}

export function installSplitProbe(load: () => Promise<ProbeDocument>, settings: Map<string, unknown>, extra: Record<string, unknown> = {}): void {
  let cached: { source: string; hash: string; lookup: (id: string) => { from: number; to: number } | undefined } | undefined;
  const positions = async () => {
    const opened = await load();
    if (!cached || cached.source !== opened.source || cached.hash !== opened.sourceMap.sourceHash) {
      const index = buildSourceSelectionIndex(opened.source, opened.sourceMap, opened.sourceMap.sourceHash);
      cached = { source: opened.source, hash: opened.sourceMap.sourceHash, lookup: (id) => index.byMapId.get(id) };
    }
    const rendered = document.querySelector<HTMLElement>('.rendered-pane');
    const root = document.querySelector<HTMLElement>('.rendered-pane .markdown-view');
    const raw = sourceViewport();
    if (!rendered || !root || !raw) return null;
    const lineOf = (offset: number | null) => (offset === null ? null : opened.source.slice(0, Math.max(0, Math.floor(offset))).split('\n').length - 1);
    const renderedOffset = renderedTopPosition(rendered, root, cached.lookup);
    const sourceOffset = raw.topPosition();
    return {
      rendered: renderedOffset,
      source: sourceOffset,
      renderedLine: lineOf(renderedOffset),
      sourceLine: lineOf(sourceOffset),
      renderedTop: rendered.scrollTop,
      sourceTop: raw.scroller()?.scrollTop ?? 0,
      renderedMax: rendered.scrollHeight - rendered.clientHeight,
      sourceMax: (raw.scroller()?.scrollHeight ?? 0) - (raw.scroller()?.clientHeight ?? 0),
    };
  };
  Object.assign(window, { __splitGate: { positions, settings, ...extra } });
}
