import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({
  isTauri: true,
  getAppSetting: vi.fn(),
  setAppSetting: vi.fn(),
  getRecentDocuments: vi.fn(),
  setRecentDocuments: vi.fn(),
}));
vi.mock('./ipc', () => ipc);

import {
  persistAppSetting,
  persistAssetFolderSetting,
  persistRecentDocumentPaths,
  readAppSetting,
  readAssetFolderSetting,
  readRecentDocumentPaths,
} from './app-settings';

async function flushQueue() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('native settings boundary', () => {
  beforeEach(() => {
    ipc.getAppSetting.mockReset();
    ipc.setAppSetting.mockReset().mockResolvedValue(undefined);
    ipc.getRecentDocuments.mockReset();
    ipc.setRecentDocuments.mockReset().mockResolvedValue([]);
  });

  it('reads settings through typed native commands and maps null to undefined', async () => {
    ipc.getAppSetting.mockResolvedValueOnce('none').mockResolvedValueOnce(null);
    expect(await readAppSetting<string>('compatibilityTarget')).toBe('none');
    expect(await readAppSetting<string>('editingEnabled')).toBeUndefined();
    expect(ipc.getAppSetting).toHaveBeenCalledWith('compatibilityTarget');
  });

  it('survives a native read failure', async () => {
    ipc.getAppSetting.mockRejectedValueOnce(new Error('unknown setting'));
    expect(await readAppSetting('nope')).toBeUndefined();
  });

  it('writes settings in call order so the last value wins', async () => {
    const order: unknown[] = [];
    ipc.setAppSetting.mockImplementation(async (_key: string, value: unknown) => {
      order.push(value);
    });
    persistAppSetting('editingEnabled', true);
    persistAppSetting('editingEnabled', false);
    await flushQueue();
    await flushQueue();
    expect(order).toEqual([true, false]);
  });

  it('keeps recent documents native: read returns the native list, write sends only paths', async () => {
    ipc.getRecentDocuments.mockResolvedValueOnce(['C:\\docs\\a.md']);
    expect(await readRecentDocumentPaths()).toEqual(['C:\\docs\\a.md']);
    persistRecentDocumentPaths(['C:\\docs\\a.md']);
    await flushQueue();
    expect(ipc.setRecentDocuments).toHaveBeenCalledWith(['C:\\docs\\a.md']);
    expect(ipc.setAppSetting).not.toHaveBeenCalled();
  });

  it('returns an empty recent list when the native read fails', async () => {
    ipc.getRecentDocuments.mockRejectedValueOnce(new Error('boom'));
    expect(await readRecentDocumentPaths()).toEqual([]);
  });

  it('persists a normalized asset folder and migrates a missing native value', async () => {
    persistAssetFolderSetting('docs\\media');
    await flushQueue();
    expect(ipc.setAppSetting).toHaveBeenCalledWith('assetFolder', 'docs/media');

    ipc.getAppSetting.mockResolvedValueOnce(undefined);
    expect(await readAssetFolderSetting()).toBe('assets');
    expect(ipc.setAppSetting).toHaveBeenLastCalledWith('assetFolder', 'assets');
  });
});
