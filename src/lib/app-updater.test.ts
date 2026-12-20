import type { Update } from '@tauri-apps/plugin-updater';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTOMATIC_UPDATE_RETRY_DELAYS_MS,
  UpdaterController,
  type UpdaterApi,
  type UpdaterHost,
} from './app-updater.svelte';

function update(version = '2.0.0'): Update {
  return { version, body: 'notes', close: vi.fn().mockResolvedValue(undefined) } as unknown as Update;
}

function host(overrides: Partial<UpdaterHost> = {}): UpdaterHost & { status: string[] } {
  const status: string[] = [];
  return {
    status,
    setStatus: (message) => { status.push(message); },
    showAbout: vi.fn(),
    hideAbout: vi.fn(),
    dirtyTabIds: () => [],
    flushPendingVisualEdit: () => true,
    settleSaves: async () => undefined,
    nextTick: async () => undefined,
    drainRecovery: async () => undefined,
    ...overrides,
  };
}

function api(overrides: Partial<UpdaterApi> = {}): UpdaterApi {
  return {
    check: vi.fn().mockResolvedValue({ state: 'current', message: 'Markdown Desktop is up to date' }),
    install: vi.fn().mockResolvedValue({ installed: true, relaunched: true }),
    ...overrides,
  };
}

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); });

describe('UpdaterController checks', () => {
  it('reports an unavailable check in the browser build only for manual requests', async () => {
    const h = host();
    const controller = new UpdaterController(h, api(), false);
    await controller.check({ quiet: true });
    expect(controller.checkState).toBe('idle');
    await controller.check({ manual: true });
    expect(controller.checkState).toBe('error');
    expect(h.status).toEqual(['Update checks are available in the desktop build']);
  });

  it('shows the banner for a new version and opens About for manual checks', async () => {
    const h = host();
    const found = update('2.0.0');
    const controller = new UpdaterController(h, api({
      check: vi.fn().mockResolvedValue({ state: 'available', update: found, message: 'Update available: v2.0.0' }),
    }), true);
    await controller.check({ manual: true });
    expect(controller.checkState).toBe('available');
    expect(controller.pending).toBe(found);
    expect(controller.showBanner).toBe(true);
    expect(h.status).toEqual(['Update available: v2.0.0']);
    expect(h.showAbout).toHaveBeenCalledOnce();
  });

  it('keeps a previously found update when a later check fails', async () => {
    const h = host();
    const found = update();
    const check = vi.fn()
      .mockResolvedValueOnce({ state: 'available', update: found, message: 'Update available: v2.0.0' })
      .mockResolvedValueOnce({ state: 'error', message: 'Could not check for updates' });
    const controller = new UpdaterController(h, api({ check }), true);
    await controller.check({ quiet: true });
    await controller.check({ manual: true });
    expect(controller.pending).toBe(found);
    expect(controller.checkState).toBe('available');
  });

  it('retries quietly with bounded back-off and skips hidden windows', async () => {
    vi.useFakeTimers();
    const check = vi.fn().mockResolvedValue({ state: 'error', message: '' });
    const controller = new UpdaterController(host(), api({ check }), true);
    controller.scheduleAutomaticCheck();
    for (const delay of AUTOMATIC_UPDATE_RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(delay);
    expect(check).toHaveBeenCalledTimes(AUTOMATIC_UPDATE_RETRY_DELAYS_MS.length);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledTimes(AUTOMATIC_UPDATE_RETRY_DELAYS_MS.length);
  });
});

describe('UpdaterController install flow', () => {
  async function available(h: UpdaterHost, apiOverrides: Partial<UpdaterApi> = {}) {
    const found = update();
    const check = vi.fn().mockResolvedValue({ state: 'available', update: found, message: '' });
    const controller = new UpdaterController(h, api({ check, ...apiOverrides }), true);
    await controller.check({ quiet: true });
    return { controller, found };
  }

  it('asks for confirmation, or warns first when documents are dirty', async () => {
    const clean = await available(host());
    clean.controller.promptInstall();
    expect(clean.controller.showConfirm).toBe(true);
    expect(clean.controller.showDirtyWarn).toBe(false);

    const h = host({ dirtyTabIds: () => ['a', 'b'] });
    const dirty = await available(h);
    dirty.controller.promptInstall();
    expect(dirty.controller.showDirtyWarn).toBe(true);
    expect(dirty.controller.dirtyCount).toBe(2);
    expect(h.hideAbout).toHaveBeenCalled();
  });

  it('protects dirty tabs with recovery snapshots before installing', async () => {
    const order: string[] = [];
    const h = host({
      dirtyTabIds: () => ['a'],
      drainRecovery: async (ids) => { order.push(`drain:${ids.join(',')}`); },
    });
    const { controller } = await available(h, {
      install: vi.fn().mockImplementation(async () => { order.push('install'); return { installed: true, relaunched: false }; }),
    });
    await controller.confirmInstall();
    expect(order).toEqual(['drain:a', 'install']);
    expect(controller.checkState).toBe('current');
    expect(controller.pending).toBeUndefined();
    expect(h.status.at(-1)).toBe('Update installed. Restart Markdown Desktop to finish.');
  });

  it('refuses to install while a recovery snapshot cannot be written', async () => {
    const install = vi.fn();
    const h = host({
      dirtyTabIds: () => ['a'],
      drainRecovery: async () => { throw new Error('disk full'); },
    });
    const { controller } = await available(h, { install });
    await controller.confirmInstall();
    expect(install).not.toHaveBeenCalled();
    expect(controller.checkState).toBe('available');
    expect(controller.showDirtyWarn).toBe(true);
    expect(h.status.at(-1)).toMatch(/Could not protect unsaved edits/);
  });

  it('keeps the update retryable after an install failure', async () => {
    const h = host();
    const { controller, found } = await available(h, {
      install: vi.fn().mockRejectedValue(new Error('network down')),
    });
    await controller.confirmInstall();
    expect(controller.checkState).toBe('available');
    expect(controller.pending).toBe(found);
    expect(controller.showConfirm).toBe(true);
    expect(controller.errorMessage).toBe('network down');
  });

  it('stops before changing state when a visual edit cannot be flushed', async () => {
    const install = vi.fn();
    const h = host({ flushPendingVisualEdit: () => false });
    const { controller } = await available(h, { install });
    await controller.confirmInstall();
    expect(controller.checkState).toBe('available');
    expect(install).not.toHaveBeenCalled();
  });

  it('records dismissals and releases the pending resource on dispose', async () => {
    const { controller, found } = await available(host());
    controller.dismissBanner();
    expect(controller.showBanner).toBe(false);
    controller.dispose();
    expect(found.close).toHaveBeenCalled();
  });
});
