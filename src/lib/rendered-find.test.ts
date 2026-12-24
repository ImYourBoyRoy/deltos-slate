import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FIND_ACTIVE_HIGHLIGHT,
  FIND_HIGHLIGHT,
  clearFindHighlights,
  customHighlightsSupported,
  findRangesIn,
  paintFindHighlights,
} from './rendered-find';

class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) { this.ranges = ranges; }
}

function article(markup: string): HTMLElement {
  const root = document.createElement('article');
  root.innerHTML = markup;
  document.body.append(root);
  return root;
}

let registry: Map<string, FakeHighlight>;

beforeEach(() => {
  registry = new Map();
  (globalThis as { Highlight?: unknown }).Highlight = FakeHighlight;
  (globalThis as { CSS?: unknown }).CSS = { ...(globalThis as { CSS?: object }).CSS, highlights: registry };
});

afterEach(() => {
  document.body.innerHTML = '';
  delete (globalThis as { Highlight?: unknown }).Highlight;
  (globalThis as { CSS?: { highlights?: unknown } }).CSS = { ...(globalThis as { CSS?: object }).CSS, highlights: undefined };
});

const texts = (ranges: Range[]) => ranges.map((range) => range.toString());

describe('rendered find highlights', () => {
  it('finds every occurrence inside a block, across inline markup, case-insensitively', () => {
    const root = article('<p id="p">Alpha beta <em>alp</em>ha <strong>AL</strong>pha ALPHA</p>');
    const ranges = findRangesIn(root.querySelector('#p')!, 'alpha', false);
    expect(texts(ranges)).toEqual(['Alpha', 'alpha', 'ALpha', 'ALPHA']);
    expect(texts(findRangesIn(root.querySelector('#p')!, 'alpha', true))).toEqual(['alpha']);
    expect(findRangesIn(root.querySelector('#p')!, '', false)).toEqual([]);
  });

  it('treats regex characters literally and ignores fold toggles and copy buttons', () => {
    const root = article('<h2 id="h"><button class="heading-fold">a.c</button>a.c and abc</h2>');
    expect(texts(findRangesIn(root.querySelector('#h')!, 'a.c', true))).toEqual(['a.c']);
  });

  it('paints all hits and emphasises the active one when rendered and source counts agree', () => {
    const root = article('<p id="a">one two one</p><p id="b">three one</p><p id="c">none here</p>');
    const result = paintFindHighlights({
      host: root,
      query: 'one',
      caseSensitive: true,
      hitBlocks: [root.querySelector('#b')!, root.querySelector('#a')!],
      activeIndex: 2,
      totalMatches: 3,
      activeBlock: root.querySelector('#b'),
    });
    expect(result.ranges).toBe(3);
    expect(registry.get(FIND_HIGHLIGHT)!.ranges).toHaveLength(2);
    const active = registry.get(FIND_ACTIVE_HIGHLIGHT)!.ranges;
    expect(active).toHaveLength(1);
    expect(active[0]!.startContainer.parentElement?.id).toBe('b'); // third in document order
    expect(result.target?.id).toBe('b');
    clearFindHighlights();
    expect(registry.size).toBe(0);
  });

  it('falls back to the first hit in the active block when the counts disagree', () => {
    const root = article('<p id="a">x one</p><p id="b">one one</p>');
    const result = paintFindHighlights({
      host: root,
      query: 'one',
      caseSensitive: false,
      hitBlocks: [root.querySelector('#a')!, root.querySelector('#b')!],
      activeIndex: 0,
      totalMatches: 5,
      activeBlock: root.querySelector('#b'),
    });
    expect(result.ranges).toBe(3);
    expect(registry.get(FIND_ACTIVE_HIGHLIGHT)!.ranges[0]!.startContainer.parentElement?.id).toBe('b');
  });

  it('degrades to a no-op without the Highlight API and never throws on an empty query', () => {
    delete (globalThis as { Highlight?: unknown }).Highlight;
    const root = article('<p id="a">one</p>');
    expect(customHighlightsSupported()).toBe(false);
    const result = paintFindHighlights({ host: root, query: 'one', caseSensitive: true, hitBlocks: [root.querySelector('#a')!], activeIndex: 0, totalMatches: 1, activeBlock: root.querySelector('#a') });
    expect(result.ranges).toBe(1);
    expect(paintFindHighlights({ host: root, query: '', caseSensitive: true, hitBlocks: [], activeIndex: 0, totalMatches: 0, activeBlock: null }).ranges).toBe(0);
  });
});
