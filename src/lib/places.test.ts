import { describe, expect, it } from 'vitest';
import {
  ago, attentionText, canUseFolder, childFolder, decisionView, isUnprotected, kindsFor, missingForConnect, progressText, resultText, statusOf, suggestName, whereOf,
  type Draft, type Place, type Summary,
} from './places';

const now = Date.UTC(2026, 11, 25, 12);

function summary(overrides: Partial<Summary> = {}): Summary {
  return {
    outcome: { type: 'done' }, finishedAt: now, succeededAt: now - 4 * 60_000, sent: 0, fetched: 0, deletedHere: 0,
    deletedThere: 0, conflicts: [], skipped: [], skippedTotal: 0, total: 0, ...overrides,
  };
}

function place(overrides: Partial<Place> = {}): Place {
  return {
    id: 'p1', name: 'Home NAS', kind: 'sftp', address: 'nas.local', user: 'me', protection: 'encrypted', allowInsecure: false,
    hasSecret: true, folder: '/docs', mode: 'backup', source: 'C:\\Notes', auto: true, wifiOnly: false, running: null,
    result: null, ...overrides,
  };
}

const draft = (overrides: Partial<Draft> = {}): Draft => ({
  place: null, kind: 'webdav', address: 'cloud.example.com', user: 'me', protection: 'encrypted', allowInsecure: false,
  secret: { password: 'x' }, keyToken: null, folderToken: null, ...overrides,
});

describe('status', () => {
  it('says when it last worked, in plain words', () => {
    expect(statusOf(place(), now)).toEqual({ tone: 'neutral', text: 'Not backed up yet' });
    expect(statusOf(place({ result: summary() }), now)).toEqual({ tone: 'good', text: 'Last backed up 4 minutes ago' });
    expect(statusOf(place({ mode: 'sync', result: summary() }), now).text).toBe('Last in sync 4 minutes ago');
    const failed = summary({ outcome: { type: 'failed', message: 'x', needsUser: false, identity: false }, succeededAt: null });
    expect(statusOf(place({ result: failed }), now)).toEqual({ tone: 'warning', text: 'Couldn’t finish. Not backed up yet.' });
  });

  it('shows the progress of a run first', () => {
    const running = { phase: 'copying' as const, done: 2, total: 1500 };
    expect(statusOf(place({ running, result: summary() }), now)).toEqual({ tone: 'busy', text: 'Checking and copying 3 of 1,500 files…' });
    expect(progressText({ phase: 'copying', done: 1, total: 1 })).toContain('1 of 1 file');
  });

  it('counts time in minutes, hours and days', () => {
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now + 60_000, now)).toBe('just now');
    expect(ago(now - 60_000, now)).toBe('1 minute ago');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(ago(now - 25 * 3_600_000, now)).toBe('yesterday');
  });

  it('lists only what happened', () => {
    expect(resultText(summary(), 'backup')).toBeNull();
    expect(resultText(summary({ sent: 1, deletedHere: 2 }), 'sync')).toBe('1 file sent, 2 files moved to the trash here.');
  });
});

describe('attention', () => {
  const failed = (needsUser: boolean, daysAgo: number) => summary({
    outcome: { type: 'failed', message: 'x', needsUser, identity: false }, succeededAt: now - daysAgo * 86_400_000,
  });
  it('is asked for only when a backup does not get by on its own', () => {
    expect(attentionText([place(), place({ result: summary() })], now)).toBeNull();
    expect(attentionText([place({ result: failed(false, 1) })], now)).toBeNull();
    expect(attentionText([place({ result: failed(false, 8) })], now)).toContain('Home NAS');
    expect(attentionText([place({ result: failed(true, 0) })], now)).toContain('Home NAS');
    expect(attentionText([place({ auto: false, result: failed(true, 0) })], now)).toBeNull();
  });
});

describe('questions', () => {
  it('offer the safe answer first and a deletion only when there is one', () => {
    const ask = (question: 'manyDeletions' | 'emptyThere' | 'otherDevice', mode: 'backup' | 'sync', here = 0, there = 0) =>
      decisionView({ question, here, there, total: 80 }, { name: 'NAS', mode });
    expect(ask('manyDeletions', 'sync', 0, 30).text).toContain('30 files were deleted on this device');
    expect(ask('manyDeletions', 'sync', 30, 0).text).toContain('30 files were deleted at “NAS”');
    expect(ask('manyDeletions', 'sync', 30, 0).keep).toBe('Bring them back');
    expect(ask('emptyThere', 'backup').remove).toBeNull();
    expect(ask('emptyThere', 'sync').remove).not.toBeNull();
    expect(ask('otherDevice', 'backup').remove).toBeNull();
  });
});

describe('connecting', () => {
  it('notices connections without protection', () => {
    expect(isUnprotected(draft())).toBe(false);
    expect(isUnprotected(draft({ address: ' HTTP://nas' }))).toBe(true);
    expect(isUnprotected(draft({ kind: 'ftp' }))).toBe(false);
    expect(isUnprotected(draft({ kind: 'ftp', protection: 'none' }))).toBe(true);
  });

  it('says what is missing', () => {
    expect(missingForConnect(draft(), false)).toBeNull();
    expect(missingForConnect(draft({ address: ' ' }), false)).toMatch(/address/);
    expect(missingForConnect(draft({ secret: {} }), false)).toMatch(/password/);
    expect(missingForConnect(draft({ secret: {} }), true)).toBeNull();
    expect(missingForConnect(draft({ kind: 'sftp', user: '' }), false)).toMatch(/user name/);
    expect(missingForConnect(draft({ address: 'http://nas' }), false)).toMatch(/without protection/);
    expect(missingForConnect(draft({ address: 'http://nas', allowInsecure: true }), false)).toBeNull();
    expect(missingForConnect(draft({ kind: 'folder' }), false)).toMatch(/folder/);
  });

  it('offers what the device and the build can do', () => {
    const ids = (hasFolders: boolean, hasGoogle: boolean, hasIcloud: boolean) => kindsFor({ hasFolders, hasGoogle, hasIcloud }).map(({ id }) => id);
    expect(ids(false, false, false)).toEqual(['smb', 'webdav', 'sftp', 'ftp']);
    expect(ids(true, true, false).slice(0, 2)).toEqual(['folder', 'googleDrive']);
    expect(ids(false, false, true)[0]).toBe('icloud');
    expect(missingForConnect(draft({ kind: 'smb', address: 'nas', user: '', secret: {} }), false)).toBeNull();
    expect(missingForConnect(draft({ kind: 'icloud', address: '', user: '', secret: {} }), false)).toBeNull();
    expect(canUseFolder('smb', '/')).toBe(false);
    expect(canUseFolder('sftp', '/')).toBe(true);
    expect(whereOf(place({ kind: 'googleDrive', address: '', user: 'me@example.com', folder: '/Deltos Slate' }))).toBe('Google Drive (me@example.com) · /Deltos Slate');
  });

  it('suggests names and walks folders', () => {
    expect(suggestName('smb', '\\\\nas', '')).toBe('nas');
    expect(suggestName('googleDrive', '', '')).toBe('Google Drive');
    expect(suggestName('webdav', 'https://cloud.example.com:8443/dav', '')).toBe('cloud.example.com');
    expect(suggestName('folder', '', 'D:\\Backups\\Slate')).toBe('Slate');
    expect(suggestName('folder', '', 'E:\\')).toBe('E');
    expect(childFolder('/', 'a')).toBe('/a');
    expect(childFolder('/a', 'b')).toBe('/a/b');
  });
});
