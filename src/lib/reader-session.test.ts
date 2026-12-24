import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const ipc = vi.hoisted(() => ({ isTauri: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('./ipc', () => ipc);

import { ReaderSession, armSilentResume, forgetSessionPositionsForTests, type ReaderSnapshot } from './reader-session';
import { READING_LINE_PX } from './reading-position';
import { flushReadingWritesForTests, resetReadingStoreForTests } from './reading-store';
import { fakeLayout, type FakeLayout } from './reader-test-layout';

const MARKUP = [
  '<h1 id="title">Title</h1>',
  '<p>lead</p>',
  '<h2 id="alpha">Alpha</h2>',
  '<p id="a1">a1</p>', '<p id="a2">a2</p>', '<p id="a3">a3</p>',
  '<h2 id="beta">Beta</h2>',
  '<p id="b1">b1</p>', '<p id="b2">b2</p>',
  '<h2 id="gamma">Gamma</h2>',
  '<p id="g1" tabindex="-1">g1</p>',
].join('');
const HEIGHTS = [80, 300, 60, 500, 500, 500, 60, 600, 600, 60, 600];

const frame = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

let layout: FakeLayout;
let snapshots: ReaderSnapshot[];
let editable = false;

let insecure: string[] = [];

function session(id = 'doc-1', path = '/notes/a.md') {
  return new ReaderSession({
    documentId: id,
    path,
    isEditable: () => editable,
    onChange: (snapshot) => snapshots.push(snapshot),
    onInsecureLink: (url) => insecure.push(url),
    reducedMotion: () => false,
  });
}

const savedCalls = () => native.invoke.mock.calls.filter((call) => call[0] === 'set_reading_state').map((call) => call[1]);

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  ipc.isTauri = true;
  native.invoke.mockReset().mockResolvedValue(null);
  resetReadingStoreForTests();
  forgetSessionPositionsForTests();
  snapshots = [];
  insecure = [];
  editable = false;
  // The scroll container: jsdom has no CSS cascade for inline overflow lookups on parents, so set it inline.
  layout = fakeLayout(MARKUP, HEIGHTS, 600, vi);
  layout.scroller.style.overflowY = 'auto';
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const last = () => snapshots.at(-1)!;

describe('reader session', () => {
  it('decorates foldable headings and publishes counts', async () => {
    const reader = session();
    await reader.mount(layout.root);
    expect(layout.root.querySelectorAll('.heading-fold')).toHaveLength(4);
    expect(last().foldableCount).toBe(4);
    expect(last().foldedCount).toBe(0);
    reader.destroy();
  });

  it('folds by clicking the toggle, never touches the source text and remembers the fold natively', async () => {
    const reader = session();
    await reader.mount(layout.root);
    const before = layout.root.textContent;
    const toggle = layout.root.querySelector<HTMLButtonElement>('#alpha > .heading-fold')!;
    toggle.click();
    expect(layout.root.querySelector('#a1')?.hasAttribute('data-fold-hidden')).toBe(true);
    expect(layout.root.querySelector('#b1')?.hasAttribute('data-fold-hidden')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(layout.root.textContent).toBe(before);
    expect(last().foldedCount).toBe(1);
    await flushReadingWritesForTests();
    expect(savedCalls().at(-1)).toMatchObject({ key: '/notes/a.md', folded: ['alpha'] });
    toggle.click();
    expect(layout.root.querySelector('#a1')?.hasAttribute('data-fold-hidden')).toBe(false);
    reader.destroy();
  });

  it('restores saved folds and drops ids that no longer exist', async () => {
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position: null, folded: ['beta', 'ghost'], opened: 1 }
      : null));
    const reader = session();
    await reader.mount(layout.root);
    expect(layout.root.querySelector('#b1')?.hasAttribute('data-fold-hidden')).toBe(true);
    expect(last().foldedCount).toBe(1);
    reader.destroy();
  });

  it('collapses the top level sections and expands everything again', async () => {
    const reader = session();
    await reader.mount(layout.root);
    reader.collapseAll();
    // title (h1) and the h2 sections are one level apart: both close, so everything below the title hides.
    expect(layout.root.querySelector('#alpha')?.hasAttribute('data-fold-hidden')).toBe(true);
    reader.expandAll();
    expect(layout.root.querySelectorAll('[data-fold-hidden]')).toHaveLength(0);
    expect(last().foldedCount).toBe(0);
    reader.destroy();
  });

  it('suspends folding while visual editing is on and leaves the DOM alone', async () => {
    editable = true;
    const reader = session();
    await reader.mount(layout.root);
    expect(layout.root.querySelector('.heading-fold')).toBeNull();
    expect(last().foldableCount).toBe(0);
    reader.toggle('alpha');
    reader.collapseAll();
    expect(layout.root.querySelector('[data-fold-hidden]')).toBeNull();
    reader.destroy();
  });

  it('opens a collapsed section when a link, find result or outline entry targets inside it', async () => {
    const reader = session();
    await reader.mount(layout.root);
    reader.toggle('alpha');
    expect(layout.root.querySelector('#a2')?.hasAttribute('data-fold-hidden')).toBe(true);
    expect(reader.navigateToFragment('a2')).toBe(true);
    expect(layout.root.querySelector('#a2')?.hasAttribute('data-fold-hidden')).toBe(false);
    expect(layout.scrollTo).toHaveBeenCalled();
    expect(reader.navigateToFragment('does-not-exist')).toBe(false);
    // Headings resolve through the same path and are not given a tab stop.
    expect(reader.scrollToHeading('beta')).toBe(true);
    expect(document.activeElement).not.toBe(layout.root.querySelector('#beta'));
    expect(reader.scrollToHeading('beta', { focus: true })).toBe(true);
    expect(document.activeElement).toBe(layout.root.querySelector('#beta'));
    reader.destroy();
  });

  it('resolves prefixed and percent-encoded fragments', async () => {
    const reader = session();
    await reader.mount(layout.root);
    layout.root.querySelector('#g1')!.id = 'user-content-fn-1';
    expect(reader.navigateToFragment('fn-1')).toBe(true);
    expect(reader.navigateToFragment('Alpha'.toLowerCase())).toBe(true);
    expect(reader.navigateToFragment('%E0%A4%A')).toBe(false);
    reader.destroy();
  });

  it('handles in-document links itself: scrolls, opens folded sections, leaves other links alone', async () => {
    const reader = session();
    await reader.mount(layout.root);
    layout.root.querySelector('#a1')!.innerHTML = '<a id="to-b2" href="#b2">to b2</a> <a id="ext" href="https://example.com/">x</a> <a id="rel" href="other.md">y</a> <a id="ghost" href="#ghost-id">z</a>';
    reader.toggle('beta');
    expect(layout.root.querySelector('#b2')?.hasAttribute('data-fold-hidden')).toBe(true);
    const click = (selector: string) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      layout.root.querySelector(selector)!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(click('#to-b2')).toBe(true);
    expect(layout.root.querySelector('#b2')?.hasAttribute('data-fold-hidden')).toBe(false);
    expect(layout.scrollTo).toHaveBeenCalled();
    // Not ours: external, relative-document and unknown fragments keep default handling.
    expect(click('#ext')).toBe(false);
    expect(click('#rel')).toBe(false);
    expect(click('#ghost')).toBe(false);
    reader.destroy();
  });

  it('asks before opening an unencrypted link, but only while reading', async () => {
    const reader = session();
    await reader.mount(layout.root);
    layout.root.querySelector('#a1')!.innerHTML = '<a id="plain" href="http://example.com/a">a</a> <a id="secure" href="https://example.com/b">b</a> <a id="mail" href="mailto:a@b.c">c</a>';
    const click = (selector: string) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      layout.root.querySelector(selector)!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(click('#plain')).toBe(true);
    expect(insecure).toEqual(['http://example.com/a']);
    expect(click('#secure')).toBe(false);
    expect(click('#mail')).toBe(false);
    expect(insecure).toHaveLength(1);
    editable = true;
    expect(click('#plain')).toBe(false);
    reader.destroy();
  });

  it('tracks progress and the heading under the reading line (scroll-spy)', async () => {
    const reader = session();
    await reader.mount(layout.root);
    await frame();
    expect(last().activeHeading).toBe('title');
    layout.scroller.scrollTop = 80 + 300 + 60 + 500 + 200; // inside alpha
    layout.scroller.dispatchEvent(new Event('scroll'));
    await frame();
    expect(last().activeHeading).toBe('alpha');
    expect(last().progress).toBeGreaterThan(0.1);
    layout.scroller.scrollTop = 1e9;
    layout.scroller.dispatchEvent(new Event('scroll'));
    await frame();
    expect(last().activeHeading).toBe('gamma');
    expect(last().progress).toBe(1);
    reader.destroy();
  });

  it('saves the position after the user scrolls, and clears it back at the top', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reader = session();
      await reader.mount(layout.root);
      layout.scroller.scrollTop = 80 + 300 + 60 + 500 + 250;
      layout.scroller.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(700);
      const saved = savedCalls().at(-1)!;
      expect(saved.position).toMatchObject({ heading: 'alpha', block: 2 });
      layout.scroller.scrollTop = 0;
      layout.scroller.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(700);
      expect(savedCalls().at(-1)!.position).toBeNull();
      reader.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers "Continue" for a far saved position instead of jumping, and never overwrites it first', async () => {
    const position = { heading: 'beta', block: 1, ratio: 0.5, fraction: 0.5 };
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position, folded: [], opened: 1 }
      : null));
    const reader = session();
    await reader.mount(layout.root);
    await frame();
    expect(last().canContinue).toBe(true);
    expect(layout.scroller.scrollTop).toBe(0);
    reader.flush();
    await flushReadingWritesForTests();
    expect(savedCalls()).toHaveLength(0);
    reader.continueReading();
    expect(layout.scroller.scrollTop).toBeGreaterThan(1500);
    expect(last().canContinue).toBe(false);
    reader.destroy();
  });

  it('returns straight to the remembered place after the app process ended, without offering Continue', async () => {
    const position = { heading: 'beta', block: 1, ratio: 0.5, fraction: 0.5 };
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position, folded: [], opened: 1 }
      : null));
    armSilentResume();
    const reader = session();
    await reader.mount(layout.root);
    await frame();
    expect(layout.scroller.scrollTop).toBeGreaterThan(1500);
    expect(last().canContinue).toBe(false);
    reader.destroy();

    // One shot: the next ordinary open is back to offering Continue.
    resetReadingStoreForTests();
    forgetSessionPositionsForTests();
    layout.scroller.scrollTop = 0;
    const next = session('doc-2', '/notes/b.md');
    await next.mount(layout.root);
    await frame();
    expect(layout.scroller.scrollTop).toBe(0);
    expect(last().canContinue).toBe(true);
    next.destroy();
  });

  it('a stale resume request expires instead of leaking into a later open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      armSilentResume();
      vi.setSystemTime(Date.now() + 60_000);
      const position = { heading: 'beta', block: 1, ratio: 0.5, fraction: 0.5 };
      native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
        ? { key: 'k', position, folded: [], opened: 1 }
        : null));
      const reader = session();
      await reader.mount(layout.root);
      await frame();
      expect(layout.scroller.scrollTop).toBe(0);
      expect(last().canContinue).toBe(true);
      reader.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not offer Continue for a position near the top, and dismissing re-enables saving', async () => {
    const near = { heading: 'title', block: 1, ratio: 0.2, fraction: 0.01 };
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position: near, folded: [], opened: 1 }
      : null));
    const reader = session();
    await reader.mount(layout.root);
    expect(last().canContinue).toBe(false);
    reader.destroy();

    const far = { heading: 'gamma', block: 0, ratio: 0, fraction: 0.9 };
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position: far, folded: [], opened: 1 }
      : null));
    resetReadingStoreForTests();
    const again = session('doc-2', '/notes/b.md');
    await again.mount(layout.root);
    expect(last().canContinue).toBe(true);
    again.dismissContinue();
    expect(last().canContinue).toBe(false);
    again.destroy();
  });

  it('resumes silently when the same document is activated again in this session', async () => {
    const first = session();
    await first.mount(layout.root);
    layout.scroller.scrollTop = 80 + 300 + 60 + 500 + 250;
    layout.scroller.dispatchEvent(new Event('scroll'));
    await frame();
    first.destroy(); // tab switch: flushes the position
    layout.scroller.scrollTop = 0;
    const second = session();
    await second.mount(layout.root);
    expect(layout.scroller.scrollTop).toBeGreaterThan(900);
    expect(last().canContinue).toBe(false);
    second.destroy();
  });

  it('does nothing persistent for an unsaved document (no path) but still folds and tracks', async () => {
    const reader = session('untitled', '');
    await reader.mount(layout.root);
    reader.toggle('alpha');
    layout.scroller.dispatchEvent(new Event('scroll'));
    await frame();
    reader.destroy();
    await flushReadingWritesForTests();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(last().foldedCount).toBe(1);
  });

  it('keeps the reader on the same words while late content shifts layout, until they scroll', async () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      disconnect() {}
    });
    const position = { heading: 'alpha', block: 2, ratio: 0, fraction: 0.2 };
    native.invoke.mockImplementation(async (command: string) => (command === 'get_reading_state'
      ? { key: 'k', position, folded: [], opened: 1 }
      : null));
    const reader = session('doc-x', '/notes/x.md');
    await reader.mount(layout.root);
    reader.continueReading();
    const resting = layout.scroller.scrollTop;
    layout.restack(HEIGHTS.map((height, index) => (index === 1 ? height + 400 : height))); // an image above loads
    observers.forEach((notify) => notify());
    expect(layout.scroller.scrollTop).toBe(resting + 400);
    // Once the reader takes over, layout changes no longer move them.
    layout.scroller.dispatchEvent(new Event('wheel'));
    layout.restack(HEIGHTS.map((height, index) => (index === 1 ? height + 900 : height)));
    observers.forEach((notify) => notify());
    expect(layout.scroller.scrollTop).toBe(resting + 400);
    reader.destroy();
  });

  it('performs keyboard scrolling and heading hops', async () => {
    const reader = session();
    await reader.mount(layout.root);
    expect(reader.perform('page-down')).toBe(true);
    expect(layout.scroller.scrollTop).toBe(528);
    expect(reader.perform('next-heading')).toBe(true);
    expect(layout.scroller.scrollTop).toBe(80 + 300 + 60 + 1500 - READING_LINE_PX); // beta: alpha is already above the line
    expect(reader.perform('bottom')).toBe(true);
    expect(layout.scroller.scrollTop).toBe(layout.scroller.scrollHeight - 600);
    expect(reader.perform('previous-heading')).toBe(true);
    expect(reader.perform('top')).toBe(true);
    expect(layout.scroller.scrollTop).toBe(0);
    expect(reader.perform('find')).toBe(false);
    reader.destroy();
  });
});
