import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefersReducedMotion, scrollIntoViewRespectingMotion, writeClipboardText } from './app-platform';

afterEach(() => { vi.unstubAllGlobals(); });

describe('app platform helpers', () => {
  it('reports clipboard success and failure instead of throwing', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await writeClipboardText('a')).toBe(true);
    expect(await writeClipboardText('b')).toBe(false);
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it('scrolls smoothly unless the user asked for reduced motion', () => {
    const element = document.createElement('div');
    const scrollIntoView = vi.fn();
    element.scrollIntoView = scrollIntoView;
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    scrollIntoViewRespectingMotion(element, 'start');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'start' });

    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
    expect(prefersReducedMotion()).toBe(true);
    scrollIntoViewRespectingMotion(element, 'center');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'center' });
  });
});
