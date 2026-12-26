// ./src/lib/places.ts
// "Places": the user's own storage. Typed calls to src-tauri/src/places and
// the wording of what they report. Passwords only ever go in: no call and no
// event brings one back.

import { invoke } from '@tauri-apps/api/core';

export type PlaceKind = 'folder' | 'googleDrive' | 'icloud' | 'webdav' | 'smb' | 'sftp' | 'ftp';
export type PlaceMode = 'backup' | 'sync';
export type Protection = 'encrypted' | 'encryptedImplicit' | 'none';
export type Answer = 'ask' | 'delete' | 'bringBack';
export type Question = 'manyDeletions' | 'emptyHere' | 'emptyThere' | 'otherDevice';

export interface Progress {
  phase: 'looking' | 'copying' | 'finishing';
  done: number;
  total: number;
}

export interface Decision {
  question: Question;
  /** Files that would be deleted on this device. */
  here: number;
  /** Files that would be deleted at the place. */
  there: number;
  total: number;
}

export type Outcome =
  | { type: 'done' }
  | { type: 'stopped' }
  | ({ type: 'decision' } & Decision)
  | { type: 'failed'; message: string; needsUser: boolean; identity: boolean };

export interface Skipped { path: string; reason: string }

export interface Summary {
  outcome: Outcome;
  finishedAt: number;
  succeededAt: number | null;
  sent: number;
  fetched: number;
  deletedHere: number;
  deletedThere: number;
  conflicts: string[];
  skipped: Skipped[];
  skippedTotal: number;
  total: number;
}

export interface Place {
  id: string;
  name: string;
  kind: PlaceKind;
  address: string;
  user: string;
  protection: Protection;
  allowInsecure: boolean;
  hasSecret: boolean;
  folder: string;
  mode: PlaceMode;
  /** The documents folder; empty for the phone's own documents. */
  source: string;
  auto: boolean;
  wifiOnly: boolean;
  running: Progress | null;
  result: Summary | null;
}

export interface PlacesList {
  /** A computer: folders can be chosen, and connected as places. */
  hasFolders: boolean;
  hasWifiChoice: boolean;
  /** Backups go on while the app is closed. */
  inBackground: boolean;
  /** This build is registered with Google. */
  hasGoogle: boolean;
  /** An iPhone or iPad. */
  hasIcloud: boolean;
  places: Place[];
}

export interface Draft {
  /** The place being changed. */
  place: string | null;
  kind: PlaceKind;
  address: string;
  user: string;
  protection: Protection;
  allowInsecure: boolean;
  secret: { password?: string | undefined; privateKey?: string | undefined; passphrase?: string | undefined };
  keyToken: string | null;
  folderToken: string | null;
}

export interface Untrusted {
  kind: 'sshHostKey' | 'certificate';
  fingerprint: string;
  /** What was accepted before: the server's identity changed. */
  previous: string | null;
}

export type Connected =
  | { state: 'ready'; session: string; folder: string; address: string }
  /** The server can't encrypt: ask, then connect with `allowInsecure`. */
  | { state: 'unprotected' }
  | { state: 'trust'; session: string; server: Untrusted };

export interface Folders {
  folder: string;
  parent: string | null;
  names: string[];
  more: boolean;
  hasFiles: boolean;
}

export interface Picked { token: string; label: string }

export interface Choices {
  name: string;
  folder: string;
  mode: PlaceMode;
  sourceToken: string | null;
  auto: boolean;
  wifiOnly: boolean;
}

export const placesIpc = {
  list: () => invoke<PlacesList>('places_list', { utcOffsetMinutes: -new Date().getTimezoneOffset() }),
  connect: (draft: Draft) => invoke<Connected>('places_connect', { draft }),
  /** Shows Google's own sign-in and answers when the person is done. */
  google: (place: string | null) => invoke<Connected>('places_google', { place }),
  googleCancel: () => invoke<void>('places_google_cancel'),
  trust: (session: string, fingerprint: string) => invoke<Connected>('places_trust', { session, fingerprint }),
  browse: (session: string, folder: string) => invoke<Folders>('places_browse', { session, folder }),
  createFolder: (session: string, folder: string, name: string) => invoke<Folders>('places_create_folder', { session, folder, name }),
  pickFolder: (title: string, location?: string) => invoke<Picked | null>('places_pick_folder', { title, location }),
  pickKey: () => invoke<Picked | null>('places_pick_key'),
  save: (session: string, choices: Choices) => invoke<string>('places_save', { session, choices }),
  remove: (id: string) => invoke<void>('places_remove', { id }),
  setAuto: (id: string, auto: boolean, wifiOnly: boolean) => invoke<void>('places_set_auto', { id, auto, wifiOnly }),
  run: (id: string, answer: Answer) => invoke<void>('places_run', { id, answer }),
  cancel: (id: string) => invoke<void>('places_cancel', { id }),
  restore: (id: string, folderToken: string | null) => invoke<void>('places_restore', { id, folderToken }),
};

export interface KindInfo { id: PlaceKind; label: string; hint: string; name: string }

export const PLACE_KINDS: readonly KindInfo[] = [
  { id: 'folder', label: 'A folder', hint: 'An external disk, a network drive, or your Google Drive, OneDrive, Dropbox or iCloud folder.', name: 'Folder' },
  { id: 'googleDrive', label: 'Google Drive', hint: 'Sign in with your own Google account. The app sees only the files it puts there.', name: 'Google Drive' },
  { id: 'icloud', label: 'iCloud Drive', hint: 'The iCloud account of this device. You find the documents in the Files app, too.', name: 'iCloud Drive' },
  { id: 'smb', label: 'A shared folder (Windows or Samba)', hint: 'A NAS or a computer that shares folders in your network. Also called SMB.', name: 'Shared folder' },
  { id: 'webdav', label: 'Nextcloud or another web storage', hint: 'Nextcloud, ownCloud and most home servers (Synology, QNAP). Also called WebDAV.', name: 'Web storage' },
  { id: 'sftp', label: 'A server with SFTP', hint: 'A server or home storage you sign in to with SSH.', name: 'Server' },
  { id: 'ftp', label: 'A server with FTP', hint: 'Older storage and web hosting. Encrypted (FTPS) when the server can.', name: 'Server' },
];

type Offers = Pick<PlacesList, 'hasFolders' | 'hasGoogle' | 'hasIcloud'>;

/** What this device and this build can connect to. */
export function kindsFor(offers: Offers): KindInfo[] {
  return PLACE_KINDS.filter(({ id }) =>
    id === 'folder' ? offers.hasFolders : id === 'googleDrive' ? offers.hasGoogle : id === 'icloud' ? offers.hasIcloud : true);
}

/** Kinds that need no address and no password here. */
export function hasServer(kind: PlaceKind): boolean {
  return kind !== 'folder' && kind !== 'googleDrive' && kind !== 'icloud';
}

/** Whether documents can go straight into this folder. */
export function canUseFolder(kind: PlaceKind, folder: string): boolean {
  return folder !== '/' || (kind !== 'smb' && kind !== 'googleDrive');
}

export const PLACE_MODES: readonly { id: PlaceMode; label: string; hint: string }[] = [
  { id: 'backup', label: 'Back up', hint: 'Copies your documents there. Nothing is ever deleted there, and replaced versions are kept for 30 days.' },
  { id: 'sync', label: 'Keep in sync', hint: 'Changes and deletions go both ways, so all your devices have the same documents. If a document changed in two places, you keep both.' },
];

/** Whether password and documents would travel readable for others. */
export function isUnprotected(draft: Pick<Draft, 'kind' | 'address' | 'protection'>): boolean {
  if (draft.kind === 'webdav') return /^\s*http:\/\//i.test(draft.address);
  return draft.kind === 'ftp' && draft.protection === 'none';
}

/** What is still missing before a connection can be tested. */
export function missingForConnect(draft: Draft, hasSavedSecret: boolean): string | null {
  if (draft.kind === 'folder') return draft.folderToken || draft.place ? null : 'Choose a folder first.';
  if (!hasServer(draft.kind)) return null;
  if (!draft.address.trim()) return 'Enter the address of your storage.';
  if (!draft.user.trim() && draft.kind !== 'webdav' && draft.kind !== 'smb') return 'Enter your user name.';
  const { password, privateKey } = draft.secret;
  if (draft.user.trim() && !password && !privateKey && !draft.keyToken && !hasSavedSecret) return 'Enter your password.';
  if (isUnprotected(draft) && !draft.allowInsecure) return 'Confirm that you want to connect without protection.';
  return null;
}

/** A name to start from: the last folder or the server. */
export function suggestName(kind: PlaceKind, address: string, folderLabel: string): string {
  if (kind === 'folder') {
    return folderLabel.split(/[\\/]/).filter(Boolean).pop()?.replace(/:$/, '') || 'Folder';
  }
  if (!hasServer(kind)) return PLACE_KINDS.find((entry) => entry.id === kind)!.name;
  const host = address.replace(/^([a-z]+:\/\/|\\\\)/i, '').split('/')[0] ?? '';
  return host.replace(/:\d+$/, '') || PLACE_KINDS.find((entry) => entry.id === kind)!.name;
}

/** `/a/b` below `folder`. */
export function childFolder(folder: string, name: string): string {
  return `${folder === '/' ? '' : folder}/${name}`;
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString('en')} files`;
}

export function ago(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'just now';
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return format.format(-hours, 'hour');
  return format.format(-Math.floor(hours / 24), 'day');
}

export type Tone = 'good' | 'busy' | 'warning' | 'neutral';
export interface Status { tone: Tone; text: string }

function lastTime(place: Place, now: number): string {
  const at = place.result?.succeededAt;
  if (!at) return place.mode === 'sync' ? 'Not in sync yet' : 'Not backed up yet';
  return `${place.mode === 'sync' ? 'Last in sync' : 'Last backed up'} ${ago(at, now)}`;
}

export function progressText({ phase, done, total }: Progress): string {
  if (phase === 'finishing') return 'Almost done…';
  if (phase === 'copying' && total > 0) {
    return `Checking and copying ${Math.min(done + 1, total).toLocaleString('en')} of ${files(total)}…`;
  }
  return done > 0 ? `Looking for changes… ${files(done)} found` : 'Looking for changes…';
}

export function statusOf(place: Place, now: number): Status {
  if (place.running) return { tone: 'busy', text: progressText(place.running) };
  const outcome = place.result?.outcome;
  switch (outcome?.type) {
    case 'decision':
      return { tone: 'warning', text: 'Waiting for your answer' };
    case 'failed':
      return { tone: 'warning', text: `Couldn’t finish. ${lastTime(place, now)}.` };
    case 'stopped':
      return { tone: 'neutral', text: `Stopped. ${lastTime(place, now)}.` };
    case 'done':
      return { tone: 'good', text: lastTime(place, now) };
    default:
      return { tone: 'neutral', text: lastTime(place, now) };
  }
}

/** Where it goes, for people. */
export function whereOf({ kind, address, user, folder }: Place): string {
  if (kind === 'folder') return folder;
  const at = kind === 'googleDrive' ? `Google Drive (${user})` : kind === 'icloud' ? 'iCloud Drive' : address;
  return folder === '/' ? at : `${at} · ${folder}`;
}

const LONG_AGO = 7 * 24 * 3_600_000;

/**
 * A backup that stopped working unnoticed is the worst kind. This is said when
 * the app starts, or null when all is well.
 */
export function attentionText(places: readonly Place[], now: number): string | null {
  const place = places.find(({ auto, running, result }) => {
    if (!auto || running || !result) return false;
    const { outcome, succeededAt } = result;
    return outcome.type === 'decision'
      || (outcome.type === 'failed' && (outcome.needsUser || now - (succeededAt ?? 0) > LONG_AGO));
  });
  return place ? `“${place.name}” needs your attention. See Settings, Backup and sync.` : null;
}

/** What the last run did, or null when there was nothing to do. */
export function resultText(summary: Summary, mode: PlaceMode): string | null {
  const parts = [
    summary.sent && `${files(summary.sent)} ${mode === 'sync' ? 'sent' : 'backed up'}`,
    summary.fetched && `${files(summary.fetched)} received`,
    summary.deletedHere && `${files(summary.deletedHere)} moved to the trash here`,
    summary.deletedThere && `${files(summary.deletedThere)} moved to “Recently deleted” there`,
  ].filter(Boolean);
  return parts.length ? `${parts.join(', ')}.` : null;
}

export interface DecisionView { text: string; keep: string; remove: string | null }

/** The question, the safe answer, and the one that deletes (if there is one). */
export function decisionView(decision: Decision, place: Pick<Place, 'name' | 'mode'>): DecisionView {
  const { question, here, there, total } = decision;
  if (question === 'otherDevice') {
    return {
      text: `Another device already uses the folder at “${place.name}”. Two devices would keep replacing each other’s documents. Choose another folder, or continue if this device takes over from the other one.`,
      keep: 'Use this folder anyway',
      remove: null,
    };
  }
  if (question === 'emptyThere') {
    const text = `The folder at “${place.name}” is empty, although ${files(total)} had been copied there. Was it emptied or replaced?`;
    return place.mode === 'backup'
      ? { text, keep: 'Back up everything again', remove: null }
      : { text, keep: 'Copy everything there again', remove: 'Delete them here too' };
  }
  if (question === 'emptyHere') {
    return {
      text: `Your documents folder is empty, but ${files(total)} are at “${place.name}”.`,
      keep: 'Bring them back',
      remove: 'Delete them there too',
    };
  }
  const where = here && there
    ? `${files(there)} were deleted on this device and ${files(here)} at “${place.name}”`
    : there ? `${files(there)} were deleted on this device` : `${files(here)} were deleted at “${place.name}”`;
  return {
    text: `${where}. That is a lot, so nothing was deleted on the other side yet.`,
    keep: 'Bring them back',
    remove: 'Delete them on both sides',
  };
}
