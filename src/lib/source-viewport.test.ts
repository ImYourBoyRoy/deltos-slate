import { describe, expect, it, vi } from 'vitest';
import { registerSourceViewport, sourceViewport, type SourceViewport } from './source-viewport';

/** A viewport with inert defaults for the parts a test does not exercise. */
const viewportWith = (parts: Partial<SourceViewport>): SourceViewport => ({
  topOffset: () => null,
  reveal: () => undefined,
  scroller: () => null,
  topPosition: () => null,
  scrollToPosition: () => null,
  rangeVisible: () => false,
  ...parts,
});


describe('source viewport registry', () => {
  it('exposes the registered editor and forgets it on unregister', () => {
    expect(sourceViewport()).toBeNull();
    const viewport = viewportWith({ topOffset: () => 42, reveal: vi.fn() });
    const unregister = registerSourceViewport(viewport);
    expect(sourceViewport()?.topOffset()).toBe(42);
    unregister();
    expect(sourceViewport()).toBeNull();
  });

  it('a stale unregister never removes a newer editor', () => {
    const first = registerSourceViewport(viewportWith({ topOffset: () => 1 }));
    const second = viewportWith({ topOffset: () => 2 });
    registerSourceViewport(second);
    first();
    expect(sourceViewport()).toBe(second);
  });
});
