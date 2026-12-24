import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const ipc = vi.hoisted(() => ({ isTauri: true }));
const settings = vi.hoisted(() => ({ read: vi.fn(), persist: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('./ipc', () => ipc);
vi.mock('./app-settings', () => ({ readAppSetting: settings.read, persistAppSetting: settings.persist }));

import { library, reopenLastWorkspace } from './library.svelte';
import type { WorkspaceInfo } from './types';

describe('library state', () => {
  beforeEach(() => {
    ipc.isTauri = true;
    native.invoke.mockReset();
    settings.read.mockReset().mockResolvedValue(undefined);
    settings.persist.mockReset();
    library.pinned = [];
    library.prefs = { sort: 'name', direction: 'asc', foldersFirst: true };
    library.reopenWorkspace = true;
  });

  it('loads pins, normalised sort preferences and the reopen switch from the native store', async () => {
    native.invoke.mockResolvedValueOnce([{ path: 'C:\\Notes\\a.md', exists: true }]);
    settings.read.mockImplementation(async (key: string) => (key === 'libraryPrefs' ? { sort: 'modified', direction: 'bogus' } : false));
    await library.load();
    expect(library.pinned).toEqual([{ path: 'C:\\Notes\\a.md', exists: true }]);
    expect(library.prefs.sort).toBe('modified');
    expect(library.prefs.direction).toBe('desc');
    expect(library.reopenWorkspace).toBe(false);
    expect(library.isPinned('c:/notes/A.md')).toBe(true);
  });

  it('keeps the defaults when the native store cannot answer', async () => {
    native.invoke.mockRejectedValueOnce(new Error('offline'));
    await library.load();
    expect(library.pinned).toEqual([]);
    expect(library.loaded).toBe(true);
  });

  it('pins through the native command and adopts the validated list it returns', async () => {
    native.invoke.mockResolvedValueOnce([{ path: '/a.md', exists: true }]);
    expect(await library.setPinned('/a.md', true)).toBe(true);
    expect(native.invoke).toHaveBeenCalledWith('set_document_pinned', { path: '/a.md', pinned: true });
    expect(library.isPinned('/a.md')).toBe(true);
    native.invoke.mockRejectedValueOnce(new Error('not a recent file'));
    expect(await library.setPinned('/other.md', true)).toBe(false);
    expect(library.pinned).toHaveLength(1);
  });

  it('pins workspace files by workspace id and relative path only', async () => {
    native.invoke.mockResolvedValueOnce([{ path: '/notes/x/y.md', exists: true }]);
    await library.setWorkspacePinned({ id: 'ws1' } as WorkspaceInfo, 'x/y.md', true);
    expect(native.invoke).toHaveBeenCalledWith('pin_workspace_document', { workspaceId: 'ws1', relativePath: 'x/y.md', pinned: true });
  });

  it('persists sort changes; switching the key resets to that key\'s natural direction', () => {
    library.setSort('modified');
    expect(library.prefs).toMatchObject({ sort: 'modified', direction: 'desc' });
    library.toggleDirection();
    expect(library.prefs.direction).toBe('asc');
    library.setFoldersFirst(false);
    expect(settings.persist).toHaveBeenLastCalledWith('libraryPrefs', expect.objectContaining({ foldersFirst: false, direction: 'asc' }));
    library.setReopenWorkspace(false);
    expect(settings.persist).toHaveBeenLastCalledWith('reopenWorkspace', false);
  });

  it('asks native code to reopen the last workspace with the scan depth', async () => {
    native.invoke.mockResolvedValueOnce(null);
    expect(await reopenLastWorkspace(4)).toBeNull();
    expect(native.invoke).toHaveBeenCalledWith('reopen_last_workspace', { maxDepth: 4 });
  });
});
