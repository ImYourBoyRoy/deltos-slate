import { afterEach, describe, expect, it, vi } from 'vitest';
import { rawTopSourceOffset, revealRawSourceOffset } from './raw-view-position';
import { registerSourceViewport, type SourceViewport } from './source-viewport';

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


describe('raw view position', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the top offset of the registered editor and is null without one', () => {
    expect(rawTopSourceOffset()).toBeNull();
    const unregister = registerSourceViewport(viewportWith({ topOffset: () => 120 }));
    expect(rawTopSourceOffset()).toBe(120);
    unregister();
  });

  it('reveals an offset once the editor mounts', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    const reveal = vi.fn();
    revealRawSourceOffset(77);
    frames.shift()?.(0);
    expect(reveal).not.toHaveBeenCalled();
    const unregister = registerSourceViewport(viewportWith({ reveal }));
    frames.shift()?.(0);
    expect(reveal).toHaveBeenCalledWith(77);
    unregister();
  });
});
