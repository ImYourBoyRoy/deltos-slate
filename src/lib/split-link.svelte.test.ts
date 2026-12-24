import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readAppSetting = vi.fn();
const persistAppSetting = vi.fn();
vi.mock('./app-settings', () => ({ readAppSetting: (key: string) => readAppSetting(key), persistAppSetting: (key: string, value: unknown) => persistAppSetting(key, value) }));

const { splitLink } = await import('./split-link.svelte');

beforeEach(() => {
  readAppSetting.mockReset();
  persistAppSetting.mockReset();
  splitLink.enabled = true;
});
afterEach(() => vi.restoreAllMocks());

describe('split link preference', () => {
  it('is on by default and when nothing is stored', async () => {
    readAppSetting.mockResolvedValue(null);
    await splitLink.load();
    expect(splitLink.enabled).toBe(true);
    expect(readAppSetting).toHaveBeenCalledWith('splitLinkScroll');
  });

  it('restores a stored off value and ignores non-boolean junk', async () => {
    readAppSetting.mockResolvedValue(false);
    await splitLink.load();
    expect(splitLink.enabled).toBe(false);
    readAppSetting.mockResolvedValue('nope');
    await splitLink.load();
    expect(splitLink.enabled).toBe(true);
  });

  it('keeps the default when the settings store is unavailable', async () => {
    readAppSetting.mockRejectedValue(new Error('no store'));
    await splitLink.load();
    expect(splitLink.enabled).toBe(true);
    expect(splitLink.loaded).toBe(true);
  });

  it('persists every change through the settings boundary', () => {
    splitLink.toggle();
    expect(splitLink.enabled).toBe(false);
    expect(persistAppSetting).toHaveBeenLastCalledWith('splitLinkScroll', false);
    splitLink.set(true);
    expect(persistAppSetting).toHaveBeenLastCalledWith('splitLinkScroll', true);
  });
});
