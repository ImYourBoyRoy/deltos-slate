import { describe, expect, it, vi } from 'vitest';
import { mergeRecentDocuments, runAppStartup, type NativeSettings, type StartupHost } from './app-startup';
import type { PathGrant, RecoveryInfo } from './types';

const settings: NativeSettings = {
  assetFolder: 'assets',
  compatibilityTarget: 'githubReadme',
  recentDocuments: ['/a.md', '/b.md'],
  editingEnabled: undefined,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function createHost(overrides: Partial<StartupHost> = {}) {
  const log: string[] = [];
  const host: StartupHost = {
    isNative: true,
    isDisposed: () => false,
    registerEvents: async () => { log.push('events'); },
    readSettings: async () => settings,
    applySettings: () => { log.push('settings'); },
    validateRecents: async (paths) => paths,
    applyRecents: (paths) => { log.push(`recents:${paths.join(',')}`); },
    readVersion: async () => '1.2.3',
    applyVersion: (version) => { log.push(`version:${version}`); },
    startupPaths: async () => [{ token: 't', kind: 'document' } as PathGrant],
    openStartupPaths: async () => { log.push('open'); },
    runAcceptance: async () => { log.push('acceptance'); },
    listRecovery: async () => [{ documentId: 'x' } as RecoveryInfo],
    applyRecovery: (items) => { log.push(`recovery:${items.length}`); },
    onNativeUnavailable: () => { log.push('unavailable'); },
    scheduleUpdateCheck: () => { log.push('update-check'); },
    ...overrides,
  };
  return { host, log };
}

describe('runAppStartup', () => {
  it('opens the command-line document before slow recents validation, version and recovery finish', async () => {
    const validation = deferred<string[]>();
    const version = deferred<string>();
    const recovery = deferred<RecoveryInfo[]>();
    const { host, log } = createHost({
      validateRecents: () => validation.promise,
      readVersion: () => version.promise,
      listRecovery: () => recovery.promise,
    });
    const done = runAppStartup(host);
    await vi.waitFor(() => expect(log).toContain('open'));
    expect(log).not.toContain('version:1.2.3');
    expect(log.some((entry) => entry.startsWith('recents:'))).toBe(false);
    expect(log.indexOf('settings')).toBeLessThan(log.indexOf('open'));
    version.resolve('1.2.3');
    recovery.resolve([]);
    validation.resolve(['/a.md']);
    await done;
    expect(log).toContain('recents:/a.md');
    expect(log.indexOf('open')).toBeLessThan(log.indexOf('version:1.2.3'));
    expect(log.indexOf('acceptance')).toBeLessThan(log.indexOf('recovery:0'));
    expect(log.at(-1)).not.toBe('unavailable');
    expect(log).toContain('update-check');
  });

  it('starts every independent native call before awaiting any of them', async () => {
    const started: string[] = [];
    const settingsGate = deferred<NativeSettings>();
    const { host } = createHost({
      registerEvents: async () => { started.push('events'); },
      readSettings: () => { started.push('settings'); return settingsGate.promise; },
      startupPaths: async () => { started.push('grants'); return []; },
      readVersion: async () => { started.push('version'); return 'v'; },
      listRecovery: async () => { started.push('recovery'); return []; },
    });
    const done = runAppStartup(host);
    // The grants wait only for listener registration, never for settings.
    await vi.waitFor(() => expect([...started].sort()).toEqual(['events', 'grants', 'recovery', 'settings', 'version']));
    settingsGate.resolve(settings);
    await done;
  });

  it('reads the startup grants only after every listener is registered', async () => {
    const registration = deferred<void>();
    const order: string[] = [];
    const { host } = createHost({
      registerEvents: async () => { await registration.promise; order.push('events-ready'); },
      startupPaths: async () => { order.push('grants'); return []; },
    });
    const done = runAppStartup(host);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    registration.resolve();
    await done;
    expect(order).toEqual(['events-ready', 'grants']);
  });

  it('reports an unavailable native bridge but still schedules the update check', async () => {
    const { host, log } = createHost({ startupPaths: async () => { throw new Error('no bridge'); } });
    await runAppStartup(host);
    expect(log).toContain('unavailable');
    expect(log).not.toContain('open');
    expect(log).toContain('update-check');
  });

  it('does not wait for native calls in a browser preview', async () => {
    const startupPaths = vi.fn();
    const { host, log } = createHost({ isNative: false, startupPaths });
    await runAppStartup(host);
    expect(startupPaths).not.toHaveBeenCalled();
    expect(log).toContain('version:0.0.0');
    expect(log).not.toContain('update-check');
  });

  it('keeps unvalidated recents when validation fails', async () => {
    const { host, log } = createHost({ validateRecents: async () => { throw new Error('offline'); } });
    await runAppStartup(host);
    expect(log).toContain('recents:/a.md,/b.md');
  });

  it('stops publishing once the shell is disposed', async () => {
    let disposed = false;
    const { host, log } = createHost({
      isDisposed: () => disposed,
      readSettings: async () => { disposed = true; return settings; },
    });
    await runAppStartup(host);
    expect(log).not.toContain('settings');
    expect(log).not.toContain('open');
  });

  it('treats an event registration failure as a missing native bridge, not a crash', async () => {
    const { host, log } = createHost({ registerEvents: async () => { throw new Error('listen failed'); } });
    await runAppStartup(host);
    expect(log).toContain('unavailable');
    expect(log).toContain('open');
  });
});

describe('mergeRecentDocuments', () => {
  it('keeps documents opened during validation first and drops duplicates', () => {
    expect(mergeRecentDocuments(['/new.md', '/a.md'], ['/a.md', '/b.md'])).toEqual(['/new.md', '/a.md', '/b.md']);
    expect(mergeRecentDocuments([], ['/a.md'])).toEqual(['/a.md']);
  });
});

describe('runAppStartup reopening the last workspace', () => {
  it('reopens it only when launch brought nothing to open', async () => {
    const reopened = vi.fn(async () => undefined);
    const empty = createHost({ startupPaths: async () => [], reopenLastWorkspace: reopened });
    await runAppStartup(empty.host);
    expect(reopened).toHaveBeenCalledOnce();

    const withFile = vi.fn(async () => undefined);
    await runAppStartup(createHost({ reopenLastWorkspace: withFile }).host);
    expect(withFile).not.toHaveBeenCalled();
  });

  it('never delays startup or turns a failed reopen into an error', async () => {
    const never = new Promise<void>(() => undefined);
    const slow = createHost({ startupPaths: async () => [], reopenLastWorkspace: () => never });
    await runAppStartup(slow.host);
    expect(slow.log).toContain('version:1.2.3');
    expect(slow.log).toContain('update-check');

    const failing = createHost({ startupPaths: async () => [], reopenLastWorkspace: async () => { throw new Error('gone'); } });
    await runAppStartup(failing.host);
    expect(failing.log).not.toContain('unavailable');
  });
});

describe('runAppStartup resuming the last document (phones)', () => {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('resumes the document first and leaves the last workspace closed when it came back', async () => {
    const resumed = vi.fn(async () => true);
    const workspace = vi.fn(async () => undefined);
    const { host, log } = createHost({ startupPaths: async () => [], resumeLastDocument: resumed, reopenLastWorkspace: workspace });
    await runAppStartup(host);
    await settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(workspace).not.toHaveBeenCalled();
    // Recovery of unsaved edits still gets its own dialog.
    expect(log).toContain('recovery:1');
  });

  it('falls back to the last workspace when there is nothing to resume or resuming fails', async () => {
    const workspace = vi.fn(async () => undefined);
    await runAppStartup(createHost({ startupPaths: async () => [], resumeLastDocument: async () => false, reopenLastWorkspace: workspace }).host);
    await settle();
    expect(workspace).toHaveBeenCalledOnce();

    const again = vi.fn(async () => undefined);
    await runAppStartup(createHost({ startupPaths: async () => [], resumeLastDocument: async () => { throw new Error('gone'); }, reopenLastWorkspace: again }).host);
    await settle();
    expect(again).toHaveBeenCalledOnce();
  });

  it('never resumes when the launch brought a document ("Open with" / "Share" wins)', async () => {
    const resumed = vi.fn(async () => true);
    await runAppStartup(createHost({ resumeLastDocument: resumed }).host);
    await settle();
    expect(resumed).not.toHaveBeenCalled();
  });

  it('does not hold up the version lookup or the update check while resuming', async () => {
    const never = new Promise<boolean>(() => undefined);
    const { host, log } = createHost({ startupPaths: async () => [], resumeLastDocument: () => never });
    await runAppStartup(host);
    expect(log).toContain('version:1.2.3');
    expect(log).toContain('update-check');
  });
});
