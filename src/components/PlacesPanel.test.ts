import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Place, PlacesList, Summary } from '../lib/places';

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    native.handlers.set(name, handler);
    return Promise.resolve(() => native.handlers.delete(name));
  },
}));
vi.hoisted(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });

import PlacesPanel from './PlacesPanel.svelte';

const done: Summary = {
  outcome: { type: 'done' }, finishedAt: Date.now(), succeededAt: Date.now() - 240_000, sent: 2, fetched: 0, deletedHere: 0,
  deletedThere: 0, conflicts: [], skipped: [], skippedTotal: 0, total: 2,
};
const nas: Place = {
  id: 'p1', name: 'NAS', kind: 'sftp', address: 'nas.local', user: 'me', protection: 'encrypted', allowInsecure: false, hasSecret: true,
  folder: '/docs', mode: 'sync', source: 'C:\\Notes', auto: true, wifiOnly: false, running: null, result: done,
};
let list: PlacesList;
let answers: Record<string, (args: Record<string, unknown>) => unknown>;

beforeEach(() => {
  list = { hasFolders: true, hasWifiChoice: false, inBackground: false, hasGoogle: false, hasIcloud: false, places: [] };
  answers = { places_list: () => structuredClone(list), list_storage_locations: () => [{ id: 'od', label: 'OneDrive' }] };
  native.handlers.clear();
  native.invoke.mockReset();
  native.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => answers[command]?.(args) ?? null);
});

const calls = (command: string) => native.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
const field = (name: string | RegExp, value: string) => fireEvent.input(screen.getByLabelText(name), { target: { value } });

describe('the list of places', () => {
  it('shows how a place is doing and lets the user run, stop and remove it', async () => {
    list.places = [nas];
    render(PlacesPanel);
    const item = await screen.findByRole('listitem', { name: 'NAS' });
    expect(within(item).getByText('Last in sync 4 minutes ago')).toBeTruthy();
    expect(within(item).getByText('2 files sent.')).toBeTruthy();
    await click('Sync NAS now');
    expect(calls('places_run')).toEqual([{ id: 'p1', answer: 'ask' }]);

    native.handlers.get('place-progress')!({ payload: { id: 'p1', phase: 'copying', done: 4, total: 10 } });
    expect(await within(item).findByText('Checking and copying 5 of 10 files…')).toBeTruthy();
    expect(within(item).getByRole('progressbar', { name: 'Progress of NAS' }).getAttribute('value')).toBe('4');
    await click('Stop NAS');
    expect(calls('places_cancel')).toEqual([{ id: 'p1' }]);

    native.handlers.get('place-changed')!({ payload: { id: 'p1' } });
    await click(await screen.findByRole('button', { name: 'Remove NAS' }).then(() => 'Remove NAS'));
    const confirm = screen.getByRole('dialog', { name: 'Remove “NAS”?' });
    expect(confirm.textContent).toContain('Your documents stay where they are');
    expect(calls('places_remove')).toEqual([]);
    await fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(calls('places_remove')).toEqual([{ id: 'p1' }]);
  });

  it('asks before many deletions and passes the answer on', async () => {
    list.places = [{ ...nas, result: { ...done, outcome: { type: 'decision', question: 'manyDeletions', here: 0, there: 30, total: 80 } } }];
    render(PlacesPanel);
    const question = await screen.findByRole('group', { name: 'Your answer is needed' });
    expect(question.textContent).toContain('30 files were deleted on this device');
    await fireEvent.click(within(question).getByRole('button', { name: 'Bring them back' }));
    await fireEvent.click(within(question).getByRole('button', { name: 'Delete them on both sides' }));
    expect(calls('places_run').map((args) => args.answer)).toEqual(['bringBack', 'delete']);
  });

  it('shows problems, left-out files and conflicts', async () => {
    list.places = [{ ...nas, result: {
      ...done, outcome: { type: 'failed', message: 'The server could not be reached.', needsUser: false, identity: false },
      conflicts: ['a (from NAS 2026-12-25).md'], skipped: [{ path: 'b?.md', reason: 'The name can’t be used.' }], skippedTotal: 7,
    } }];
    render(PlacesPanel);
    expect(await screen.findByText('The server could not be reached.')).toBeTruthy();
    expect(screen.getByText('7 files were left out')).toBeTruthy();
    expect(screen.getByText('and 6 more')).toBeTruthy();
    expect(screen.getByText('a (from NAS 2026-12-25).md')).toBeTruthy();
  });

  it('restores into a folder the user picks', async () => {
    list.places = [nas];
    answers.places_pick_folder = () => ({ token: 't', label: 'C:\\Out' });
    render(PlacesPanel);
    await fireEvent.click(await screen.findByRole('button', { name: 'Restore from NAS' }));
    await click('Restore');
    await waitFor(() => expect(calls('places_restore')).toEqual([{ id: 'p1', folderToken: 't' }]));
    native.handlers.get('place-restored')!({ payload: { id: 'p1', folder: 'C:\\Out\\Restored', summary: { ...done, fetched: 3 } } });
    expect(await screen.findByText(/3 files were restored/)).toBeTruthy();
  });
});

describe('setting up a place', () => {
  const folders = (folder: string, names: string[]) => ({ folder, parent: folder === '/' ? null : '/', names, more: false, hasFiles: false });

  it('goes from the kind to a saved place, and forgets the password', async () => {
    let trusted = false;
    answers.places_connect = () => ({ state: 'trust', session: 's', server: { kind: 'sshHostKey', fingerprint: 'SHA256:abc', previous: null } });
    answers.places_trust = () => { trusted = true; return { state: 'ready', session: 's', folder: '/', address: 'nas.local' }; };
    answers.places_browse = ({ folder }) => folders(folder as string, folder === '/' ? ['docs'] : []);
    answers.places_pick_folder = () => ({ token: 'src', label: 'C:\\Notes' });
    render(PlacesPanel);
    await click('Set up a backup…');
    await fireEvent.click(screen.getByRole('radio', { name: /SFTP/ }));
    await click('Continue');

    await click('Test connection');
    expect(screen.getByRole('alert').textContent).toContain('address');
    expect(calls('places_connect')).toEqual([]);
    await field('Address', 'nas.local');
    await field('User name', 'me');
    await field('Password', 'generated-for-test');
    await click('Test connection');

    // Nothing goes on before the user accepted the server.
    expect(await screen.findByText('SHA256:abc')).toBeTruthy();
    expect(trusted).toBe(false);
    await click('Yes, this is my server');
    expect(calls('places_trust')).toEqual([{ session: 's', fingerprint: 'SHA256:abc' }]);

    await fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
    await screen.findByText('/docs');
    await click('Use this folder');
    await fireEvent.click(await screen.findByRole('radio', { name: /Keep in sync/ }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('nas.local');
    await click('Save and start');
    expect((await screen.findByRole('alert')).textContent).toContain('folder with your documents');
    await click('Choose a folder…');
    await screen.findByText('C:\\Notes');
    await click('Save and start');
    await waitFor(() => expect(calls('places_save')).toEqual([{ session: 's', choices: {
      name: 'nas.local', folder: '/docs', mode: 'sync', sourceToken: 'src', auto: true, wifiOnly: false,
    } }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The password was sent once, to be stored, and never again.
    const sent = native.invoke.mock.calls.filter(([, args]) => JSON.stringify(args ?? {}).includes('generated-for-test'));
    expect(sent.map(([command]) => command)).toEqual(['places_connect']);
  });

  it('warns loudly when a known server changed', async () => {
    list.places = [nas];
    answers.places_connect = () => ({ state: 'trust', session: 's', server: { kind: 'sshHostKey', fingerprint: 'SHA256:new', previous: 'SHA256:old' } });
    render(PlacesPanel);
    await fireEvent.click(await screen.findByRole('button', { name: 'Change NAS' }));
    await click('Test connection');
    expect((await screen.findByRole('alert')).textContent).toContain('not the server you connected to before');
    expect(screen.getByText('SHA256:old')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept the new identity' }).className).toContain('danger-button');
    await click('Back');
    expect(screen.getByLabelText('Address')).toBeTruthy();
    expect(calls('places_trust')).toEqual([]);
  });

  it('connects without protection only after the user agreed', async () => {
    answers.places_connect = () => { throw { kind: 'Message', detail: 'Couldn’t reach it.' }; };
    render(PlacesPanel);
    await click('Set up a backup…');
    await fireEvent.click(screen.getByRole('radio', { name: /Nextcloud/ }));
    await click('Continue');
    await field('Address', 'http://nas.local');
    await field('User name', 'me');
    await field('Password', 'generated-for-test');
    await click('Test connection');
    expect(calls('places_connect')).toEqual([]);
    await fireEvent.click(screen.getByRole('checkbox', { name: /I understand/ }));
    await click('Test connection');
    expect(await screen.findByText('Couldn’t reach it.')).toBeTruthy();
    expect((calls('places_connect')[0] as { draft: { allowInsecure: boolean } }).draft.allowInsecure).toBe(true);
  });

  it('offers no folders on a phone', async () => {
    list.hasFolders = false;
    list.hasWifiChoice = true;
    render(PlacesPanel);
    await waitFor(() => expect(calls('places_list')).toHaveLength(1));
    await screen.findByRole('button', { name: 'Set up a backup…' });
    await click('Set up a backup…');
    expect(screen.queryByRole('radio', { name: /external disk/ })).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(4);
  });

  it('connects to a Samba server and asks when it cannot encrypt', async () => {
    let asked = 0;
    answers.places_connect = () => (asked++ ? { state: 'ready', session: 's', folder: '/', address: 'nas' } : { state: 'unprotected' });
    answers.places_browse = ({ folder }) => ({ folder, parent: folder === '/' ? null : '/', names: folder === '/' ? ['home'] : [], more: false, hasFiles: false });
    render(PlacesPanel);
    await click('Set up a backup…');
    await fireEvent.click(screen.getByRole('radio', { name: /Samba/ }));
    await click('Continue');
    await field('Address', '100.64.1.2');
    await click('Test connection');
    // A guest needs no name and no password.
    expect(await screen.findByText(/Your server cannot encrypt/)).toBeTruthy();
    await click('Test connection');
    expect(calls('places_connect')).toHaveLength(1);
    await fireEvent.click(screen.getByRole('checkbox', { name: /I understand/ }));
    await click('Test connection');
    // The top only lists the shares.
    const use = await screen.findByRole('button', { name: 'Use this folder' });
    expect((use as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText('New folder in here')).toBeNull();
    await click('home');
    await waitFor(() => expect((use as HTMLButtonElement).disabled).toBe(false));
  });

  it('signs in to Google Drive in the browser, and stops waiting on request', async () => {
    list.hasGoogle = true;
    let finish: (value: unknown) => void = () => undefined;
    answers.places_google = () => new Promise((resolve) => { finish = resolve; });
    answers.places_browse = ({ folder }) => ({ folder, parent: '/', names: [], more: false, hasFiles: false });
    render(PlacesPanel);
    await click('Set up a backup…');
    await fireEvent.click(screen.getByRole('radio', { name: /Google account/ }));
    await click('Continue');
    expect(screen.queryByLabelText('Password')).toBeNull();
    await click('Sign in with Google');
    await click('Stop waiting');
    expect(calls('places_google_cancel')).toHaveLength(1);
    finish({ state: 'ready', session: 's', folder: '/Deltos Slate', address: '' });
    await click('Use this folder');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Google Drive');
  });
});
