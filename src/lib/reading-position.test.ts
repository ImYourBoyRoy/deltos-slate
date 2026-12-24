import { afterEach, describe, expect, it } from 'vitest';
import {
  READING_LINE_PX,
  captureReadingPosition,
  isFarFromTop,
  isNearTop,
  readingBlocks,
  resolveReadingPosition,
  samePosition,
} from './reading-position';
import { fakeLayout } from './reader-test-layout';

const MARKUP = [
  '<p>Intro paragraph</p>',
  '<h2 id="alpha">Alpha</h2>',
  '<p>a1</p>', '<p>a2</p>', '<p>a3</p>',
  '<h2 id="beta">Beta</h2>',
  '<p>b1</p>', '<p>b2</p>',
].join('');
const HEIGHTS = [300, 60, 400, 400, 400, 60, 500, 500];

afterEach(() => { document.body.innerHTML = ''; });

describe('reading position', () => {
  it('anchors to the nearest heading, block offset and in-block ratio', () => {
    const layout = fakeLayout(MARKUP, HEIGHTS);
    layout.scroller.scrollTop = 300 + 60 + 400 + 200 - READING_LINE_PX; // halfway through a2
    const position = captureReadingPosition(layout.scroller, layout.blocks)!;
    expect(position.heading).toBe('alpha');
    expect(position.block).toBe(2);
    expect(position.ratio).toBeCloseTo(0.5, 2);
    expect(position.fraction).toBeGreaterThan(0);
  });

  it('uses a null heading above the first heading and survives a re-wrap', () => {
    const layout = fakeLayout(MARKUP, HEIGHTS);
    layout.scroller.scrollTop = 100;
    const above = captureReadingPosition(layout.scroller, layout.blocks)!;
    expect(above.heading).toBeNull();
    expect(above.block).toBe(0);

    // Resize: everything gets 1.5x taller. The anchor still resolves to the same spot.
    layout.scroller.scrollTop = 300 + 60 + 400 + 200 - READING_LINE_PX;
    const saved = captureReadingPosition(layout.scroller, layout.blocks)!;
    layout.restack(HEIGHTS.map((height) => height * 1.5));
    const offset = resolveReadingPosition(layout.scroller, layout.blocks, saved)!;
    layout.scroller.scrollTop = offset;
    const again = captureReadingPosition(layout.scroller, layout.blocks)!;
    expect(again.heading).toBe('alpha');
    expect(again.block).toBe(2);
    expect(again.ratio).toBeCloseTo(0.5, 1);
  });

  it('falls back to the whole-document fraction when the heading is gone', () => {
    const layout = fakeLayout(MARKUP, HEIGHTS);
    const offset = resolveReadingPosition(layout.scroller, layout.blocks, { heading: 'deleted', block: 3, ratio: 0.2, fraction: 0.5 });
    const range = layout.scroller.scrollHeight - layout.scroller.clientHeight;
    expect(offset).toBe(Math.round(range * 0.5));
  });

  it('resolves into a folded block by landing on the nearest visible block', () => {
    const layout = fakeLayout(MARKUP, HEIGHTS);
    const [, , a1, a2, a3] = layout.blocks;
    layout.hide(a2!);
    layout.hide(a3!);
    const offset = resolveReadingPosition(layout.scroller, layout.blocks, { heading: 'alpha', block: 3, ratio: 0.7, fraction: 0.4 })!;
    // Lands at the top of a1 (the nearest visible block), not inside hidden a2/a3.
    expect(offset).toBe(Math.min(layout.scroller.scrollHeight - layout.scroller.clientHeight, 300 + 60 - READING_LINE_PX));
    expect(a1).toBeTruthy();
  });

  it('is empty without blocks and never throws on degenerate layout', () => {
    const layout = fakeLayout('', []);
    expect(captureReadingPosition(layout.scroller, [])).toBeNull();
    expect(resolveReadingPosition(layout.scroller, [], { heading: null, block: 5, ratio: 9, fraction: Number.NaN })).toBeNull();
  });

  it('prefers source-mapped roots and skips nested mapped nodes', () => {
    const root = document.createElement('article');
    root.innerHTML = '<div data-map-id="a"><p data-map-id="b">x</p></div><p data-map-id="c">y</p><div class="block-handle-layer" data-map-id="z"></div>';
    expect(readingBlocks(root).map((element) => element.getAttribute('data-map-id'))).toEqual(['a', 'c']);
    const bare = document.createElement('article');
    bare.innerHTML = '<p>one</p><p>two</p>';
    expect(readingBlocks(bare)).toHaveLength(2);
  });

  it('decides what is far from the top and when a position changed', () => {
    const layout = fakeLayout(MARKUP, HEIGHTS);
    expect(isFarFromTop(layout.scroller, 800)).toBe(false);
    expect(isFarFromTop(layout.scroller, 1200)).toBe(true);
    expect(isFarFromTop(layout.scroller, null)).toBe(false);
    const base = { heading: 'alpha', block: 1, ratio: 0.5, fraction: 0.3 };
    expect(samePosition(base, { ...base, ratio: 0.51 })).toBe(true);
    expect(samePosition(base, { ...base, block: 2 })).toBe(false);
    expect(samePosition(null, null)).toBe(true);
    expect(isNearTop({ heading: null, block: 0, ratio: 0, fraction: 0 })).toBe(true);
    expect(isNearTop(base)).toBe(false);
  });
});
