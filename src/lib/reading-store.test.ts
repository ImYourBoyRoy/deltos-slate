import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const ipc = vi.hoisted(() => ({ isTauri: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('./ipc', () => ipc);

import {
  flushReadingWritesForTests,
  loadOpenedTimes,
  loadReadingState,
  readingKey,
  resetReadingStoreForTests,
  saveReadingState,
  touchReadingState,
} from './reading-store';

const POSITION = { heading: 'alpha', block: 2, ratio: 0.5, fraction: 0.25 };

describe('native reading store', () => {
  beforeEach(() => {
    ipc.isTauri = true;
    native.invoke.mockReset().mockResolvedValue(undefined);
    resetReadingStoreForTests();
    localStorage.clear();
  });

  it('reads one entry through the typed command, maps it and caches it for the session', async () => {
    native.invoke.mockResolvedValueOnce({ key: 'c:/a.md', position: POSITION, folded: ['one', 4, 'two'], opened: 9 });
    const first = await loadReadingState('C:\\A.md');
    expect(first).toEqual({ position: POSITION, folded: ['one', 'two'], opened: 9 });
    expect(native.invoke).toHaveBeenCalledWith('get_reading_state', { key: 'C:\\A.md' });
    await loadReadingState('c:/a.md');
    expect(native.invoke).toHaveBeenCalledTimes(1);
  });

  it('treats missing, malformed and failing reads as "nothing remembered"', async () => {
    native.invoke.mockResolvedValueOnce(null);
    expect(await loadReadingState('/x.md')).toBeNull();
    native.invoke.mockResolvedValueOnce({ position: { heading: 'x', fraction: 'NaN' }, folded: 'nope' });
    expect(await loadReadingState('/y.md')).toEqual({ position: null, folded: [], opened: 0 });
    native.invoke.mockRejectedValueOnce(new Error('boom'));
    expect(await loadReadingState('/z.md')).toBeNull();
    expect(await loadReadingState('   ')).toBeNull();
  });

  it('writes in order through the native command and a later save wins over a stale read', async () => {
    saveReadingState('/a.md', POSITION, ['one']);
    saveReadingState('/a.md', null, []);
    await flushReadingWritesForTests();
    expect(native.invoke.mock.calls.map((call) => [call[0], call[1].position, call[1].folded])).toEqual([
      ['set_reading_state', POSITION, ['one']],
      ['set_reading_state', null, []],
    ]);
    expect(await loadReadingState('/a.md')).toBeNull();
  });

  it('keeps the opened time when position and folds are cleared', async () => {
    touchReadingState('/b.md');
    await loadReadingState('/b.md'); // seeds the session entry (native returned undefined)
    saveReadingState('/b.md', POSITION, []);
    touchReadingState('/b.md');
    saveReadingState('/b.md', null, []);
    const state = await loadReadingState('/b.md');
    expect(state?.position).toBeNull();
    expect(state?.opened).toBeGreaterThan(0);
  });

  it('survives native write failures silently', async () => {
    native.invoke.mockRejectedValue(new Error('disk full'));
    saveReadingState('/c.md', POSITION, []);
    touchReadingState('/c.md');
    await expect(flushReadingWritesForTests()).resolves.toBeUndefined();
  });

  it('asks for opened times in one call and pads missing answers with zero', async () => {
    native.invoke.mockResolvedValueOnce([5, 'bad']);
    expect(await loadOpenedTimes(['/a.md', '/b.md', '/c.md'])).toEqual([5, 0, 0]);
    expect(await loadOpenedTimes([])).toEqual([]);
    native.invoke.mockRejectedValueOnce(new Error('x'));
    expect(await loadOpenedTimes(['/a.md'])).toEqual([0]);
  });

  it('falls back to one bounded localStorage map in a browser preview', async () => {
    ipc.isTauri = false;
    saveReadingState('/prev.md', POSITION, ['one']);
    resetReadingStoreForTests();
    expect(await loadReadingState('/prev.md')).toEqual({ position: POSITION, folded: ['one'], opened: 0 });
    expect(native.invoke).not.toHaveBeenCalled();
    for (let index = 0; index < 130; index += 1) saveReadingState(`/many/${index}.md`, POSITION, []);
    const stored = JSON.parse(localStorage.getItem('markdown-native-reading-state') ?? '{}') as Record<string, unknown>;
    expect(Object.keys(stored).length).toBeLessThanOrEqual(100);
    expect(stored['/many/129.md']).toBeTruthy();
  });

  it('normalises cache keys the way each platform treats case', () => {
    expect(readingKey('C:\\Notes\\A.md')).toBe('c:/notes/a.md');
    expect(readingKey('/home/u/Notes.md')).toBe('/home/u/Notes.md');
    expect(readingKey('//server/Share/A.md')).toBe('//server/share/a.md');
  });
});
