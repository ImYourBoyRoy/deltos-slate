import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  blendTowardsEnd,
  createSplitScrollLink,
  renderedTopPosition,
  scrollRenderedToPosition,
} from './split-scroll-link';
import type { SourceViewport } from './source-viewport';

/** Four mapped blocks, 100 px tall from y=40 (a 40 px margin above the first one), mapped to source 0..400. */
const SPANS: Record<string, { from: number; to: number }> = {
  a: { from: 0, to: 100 },
  b: { from: 100, to: 200 },
  c: { from: 200, to: 300 },
  d: { from: 300, to: 400 },
};

function box(element: HTMLElement, top: number, height: number) {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }),
  });
  Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => [{}] });
}

function build(scrollTop = 0) {
  document.body.innerHTML = '';
  const pane = document.createElement('div');
  pane.className = 'rendered-pane';
  pane.style.overflowY = 'auto';
  const root = document.createElement('article');
  root.className = 'markdown-view';
  pane.append(root);
  document.body.append(pane);
  // Geometry is expressed relative to the scroller, shifted by its scrollTop like a real layout.
  const offset = () => -pane.scrollTop;
  box(pane, 0, 300);
  const ids = Object.keys(SPANS);
  const blocks = ids.map((id, index) => {
    const element = document.createElement('p');
    element.dataset.mapId = id;
    root.append(element);
    const top = 40 + index * 100;
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      get: () => () => ({ top: top + offset(), bottom: top + 100 + offset(), height: 100, left: 0, right: 100, width: 100, x: 0, y: top + offset(), toJSON: () => ({}) }),
    });
    Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => [{}] });
    return element;
  });
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 500 });
  Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 300 });
  pane.scrollTop = scrollTop;
  return { pane, root, blocks, lookup: (id: string) => SPANS[id] };
}

describe('rendered pane position', () => {
  it('reports the source offset at the top edge, interpolated through the block under it', () => {
    const { pane, root, lookup } = build(90);
    // Edge at y=90 is 50 px (half) into block "a" (top 40, 100 tall): offset 50... block a spans 0..100.
    expect(renderedTopPosition(pane, root, lookup)).toBeCloseTo(50, 5);
  });

  it('clamps above the first block to its start', () => {
    const { pane, root, lookup } = build(0);
    expect(renderedTopPosition(pane, root, lookup)).toBe(0);
  });

  it('inverts: the scrollTop that puts an offset at the top edge', () => {
    const { pane, root, lookup } = build(0);
    expect(scrollRenderedToPosition(pane, root, lookup, 250)).toBeCloseTo(40 + 200 + 50, 5);
    expect(scrollRenderedToPosition(pane, root, lookup, 100)).toBeCloseTo(140, 5);
  });

  it('refines into the smallest mapped descendant (a list item inside a list)', () => {
    const { pane, root, blocks } = build(0);
    const spans = { ...SPANS, item1: { from: 200, to: 250 }, item2: { from: 250, to: 300 } };
    const list = blocks[2]!; // "c": top 240, 100 tall
    const first = document.createElement('li');
    first.dataset.mapId = 'item1';
    const second = document.createElement('li');
    second.dataset.mapId = 'item2';
    list.append(first, second);
    box(first, 240, 20);
    box(second, 260, 80);
    expect(scrollRenderedToPosition(pane, root, (id) => spans[id as keyof typeof spans], 250)).toBeCloseTo(260, 5);
  });

  it('returns null while nothing is mounted or the offset precedes every block', () => {
    document.body.innerHTML = '<div class="rendered-pane"><article class="markdown-view"></article></div>';
    const pane = document.querySelector<HTMLElement>('.rendered-pane')!;
    const root = document.querySelector<HTMLElement>('.markdown-view')!;
    expect(renderedTopPosition(pane, root, () => undefined)).toBeNull();
    expect(scrollRenderedToPosition(pane, root, () => undefined, 5)).toBeNull();
  });
});

describe('blendTowardsEnd', () => {
  const driver = (scrollTop: number) => {
    const element = document.createElement('div');
    Object.defineProperty(element, 'scrollHeight', { value: 1000 });
    Object.defineProperty(element, 'clientHeight', { value: 200 });
    element.scrollTop = scrollTop;
    return element;
  };

  it('is the identity through the middle', () => {
    expect(blendTowardsEnd(500, driver(300), 900)).toBe(500);
  });

  it('reaches the peer start and end when the driver does', () => {
    expect(blendTowardsEnd(60, driver(0), 900)).toBe(0);
    expect(blendTowardsEnd(500, driver(800), 900)).toBe(900);
  });

  it('eases in over the first and last stretch', () => {
    const near = blendTowardsEnd(500, driver(750), 900);
    expect(near).toBeGreaterThan(500);
    expect(near).toBeLessThan(900);
    const start = blendTowardsEnd(100, driver(48), 900);
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(100);
  });

  it('never pulls a peer that is already past its end back', () => {
    expect(blendTowardsEnd(950, driver(790), 900)).toBe(950);
  });
});

describe('createSplitScrollLink', () => {
  let frames: FrameRequestCallback[];
  let now = 0;

  beforeEach(() => {
    frames = [];
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const flush = () => { while (frames.length) frames.shift()?.(0); };

  function setup(enabled = () => true) {
    const rendered = build(90);
    Object.defineProperty(rendered.pane, 'scrollHeight', { configurable: true, value: 900 });
    const sourcePane = document.createElement('div');
    sourcePane.className = 'source-pane';
    const raw = document.createElement('div');
    sourcePane.append(raw);
    document.body.append(sourcePane);
    Object.defineProperty(raw, 'scrollHeight', { configurable: true, value: 800 });
    Object.defineProperty(raw, 'clientHeight', { configurable: true, value: 300 });
    const scrollToPosition = vi.fn((offset: number) => { raw.scrollTop = offset * 2; return raw.scrollTop; });
    const viewport: SourceViewport = {
      topOffset: () => null,
      reveal: () => undefined,
      scroller: () => raw,
      topPosition: () => raw.scrollTop / 2,
      scrollToPosition,
      rangeVisible: () => true,
    };
    const link = createSplitScrollLink({ renderedScroller: () => rendered.pane, lookup: rendered.lookup, enabled, sourceViewport: () => viewport });
    link.start();
    return { ...rendered, raw, scrollToPosition, link };
  }

  it('moves the Raw pane to the rendered pane position after a user scroll', () => {
    const { pane, raw, link, scrollToPosition } = setup();
    pane.dispatchEvent(new Event('wheel', { bubbles: true }));
    pane.scrollTop = 190;
    pane.dispatchEvent(new Event('scroll'));
    flush();
    // Edge at y=190 is 1.5 blocks in: block "b" (top 140), halfway: source offset 150.
    expect(scrollToPosition).toHaveBeenCalledWith(expect.closeTo(150, 5));
    expect(raw.scrollTop).toBeCloseTo(300, 0);
    link.stop();
  });

  it('ignores the echo of its own scroll and a peer scroll that is not user driven', () => {
    const { pane, raw, link, scrollToPosition } = setup();
    pane.dispatchEvent(new Event('wheel', { bubbles: true }));
    pane.scrollTop = 190;
    pane.dispatchEvent(new Event('scroll'));
    flush();
    scrollToPosition.mockClear();
    raw.dispatchEvent(new Event('scroll')); // the echo of what the module just set
    flush();
    expect(scrollToPosition).not.toHaveBeenCalled();
    // CodeMirror re-measuring moves the Raw pane while the reader is still scrolling the rendered one.
    raw.scrollTop = 17;
    raw.dispatchEvent(new Event('scroll'));
    flush();
    expect(pane.scrollTop).toBeCloseTo(190, 0);
    link.stop();
  });

  it('lets the Raw pane drive once the reader touches it', () => {
    const { pane, raw, link } = setup();
    raw.dispatchEvent(new Event('wheel', { bubbles: true }));
    raw.scrollTop = 200; // source position 100: the start of block "b"
    raw.dispatchEvent(new Event('scroll'));
    flush();
    expect(pane.scrollTop).toBeCloseTo(140, 0);
    link.stop();
  });

  it('does nothing while linking is off', () => {
    let on = false;
    const { pane, link, scrollToPosition } = setup(() => on);
    pane.dispatchEvent(new Event('wheel', { bubbles: true }));
    pane.scrollTop = 190;
    pane.dispatchEvent(new Event('scroll'));
    flush();
    expect(scrollToPosition).not.toHaveBeenCalled();
    on = true;
    pane.scrollTop = 195;
    pane.dispatchEvent(new Event('scroll'));
    flush();
    expect(scrollToPosition).toHaveBeenCalled();
    link.stop();
  });

  it('stops listening once stopped', () => {
    const { pane, link, scrollToPosition } = setup();
    link.stop();
    pane.dispatchEvent(new Event('wheel', { bubbles: true }));
    pane.scrollTop = 190;
    pane.dispatchEvent(new Event('scroll'));
    flush();
    expect(scrollToPosition).not.toHaveBeenCalled();
  });
});
