/**
 * Precise in-text Find highlights for the rendered reader.
 *
 * The Find state works on Markdown source offsets and tells the pane which
 * blocks contain hits. This module narrows that to the actual words: it walks
 * the visible text of just those blocks, builds DOM ranges for the query and
 * paints them with the CSS Custom Highlight API (no DOM mutation, so selection
 * and the source map are untouched). Without the API nothing is painted and
 * the pane's block outlines remain the fallback.
 */

export const FIND_HIGHLIGHT = 'reader-find';
export const FIND_ACTIVE_HIGHLIGHT = 'reader-find-active';

interface HighlightRegistry {
  set(name: string, highlight: unknown): unknown;
  delete(name: string): unknown;
}
type HighlightConstructor = new (...ranges: Range[]) => unknown;

function registry(): { highlights: HighlightRegistry; Highlight: HighlightConstructor } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

export function customHighlightsSupported(): boolean {
  return registry() !== null;
}

const SKIPPED = '.heading-fold, .copy-code, script, style, .block-handle-layer';

function textNodes(root: Element): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      return parent && !parent.closest(SKIPPED) && node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/**
 * Occurrences of `query` inside one block. Text split across inline elements
 * (`foo <em>bar</em>`) still matches because the block's text nodes are joined.
 */
export function findRangesIn(block: Element, query: string, caseSensitive: boolean): Range[] {
  if (!query) return [];
  const nodes = textNodes(block);
  if (!nodes.length) return [];
  const text = nodes.map((node) => node.nodeValue ?? '').join('');
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(escaped, caseSensitive ? 'gu' : 'giu');
  const starts: number[] = [];
  let total = 0;
  for (const node of nodes) {
    starts.push(total);
    total += node.nodeValue?.length ?? 0;
  }
  const locate = (offset: number, preferEnd: boolean): { node: Text; offset: number } => {
    let low = 0;
    let high = nodes.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    // An end offset exactly on a node boundary belongs to the previous node.
    if (preferEnd && low > 0 && starts[low] === offset) low -= 1;
    const node = nodes[low]!;
    return { node, offset: Math.min(node.nodeValue?.length ?? 0, offset - starts[low]!) };
  };
  const ranges: Range[] = [];
  for (const match of text.matchAll(matcher)) {
    if (match.index === undefined || !match[0]) continue;
    const start = locate(match.index, false);
    const end = locate(match.index + match[0].length, true);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    ranges.push(range);
  }
  return ranges;
}

export interface FindPaintInput {
  host: HTMLElement;
  query: string;
  caseSensitive: boolean;
  /** Elements of every block that holds a hit (from the source-map projection). */
  hitBlocks: readonly Element[];
  /** Index of the active match among all matches, in document order. */
  activeIndex: number;
  /** Total matches counted from the source. */
  totalMatches: number;
  /** The block that holds the active match. */
  activeBlock: Element | null;
}

export interface FindPaintResult {
  ranges: number;
  /** The element to scroll to for the active match (its exact text when known). */
  target: Element | null;
}

export function clearFindHighlights(): void {
  const api = registry();
  api?.highlights.delete(FIND_HIGHLIGHT);
  api?.highlights.delete(FIND_ACTIVE_HIGHLIGHT);
}

/** Paint all hits and emphasise the active one. Returns what was found. */
export function paintFindHighlights(input: FindPaintInput): FindPaintResult {
  const api = registry();
  clearFindHighlights();
  if (!input.query || !input.hitBlocks.length) return { ranges: 0, target: input.activeBlock };
  const ordered = [...new Set(input.hitBlocks)].filter((block) => input.host.contains(block))
    .sort((left, right) => (left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const ranges = ordered.flatMap((block) => findRangesIn(block, input.query, input.caseSensitive));
  if (!ranges.length) return { ranges: 0, target: input.activeBlock };
  // When the rendered text agrees with the source count, the n-th source
  // match is the n-th range; otherwise fall back to the first hit in the
  // active block (syntax characters can make the two disagree).
  let active: Range | undefined;
  if (ranges.length === input.totalMatches) active = ranges[input.activeIndex];
  if (!active && input.activeBlock) active = ranges.find((range) => input.activeBlock!.contains(range.startContainer));
  if (api) {
    api.highlights.set(FIND_HIGHLIGHT, new api.Highlight(...ranges.filter((range) => range !== active)));
    if (active) api.highlights.set(FIND_ACTIVE_HIGHLIGHT, new api.Highlight(active));
  }
  const target = active?.startContainer.parentElement ?? input.activeBlock;
  return { ranges: ranges.length, target };
}
