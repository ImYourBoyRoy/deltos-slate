/**
 * Webview side of the native reading-state store (`src-tauri/src/reading_state.rs`).
 *
 * Rust owns persistence, validation and the LRU bound; this module only asks
 * for one document's entry, replaces it, and keeps a small session cache so a
 * tab switch never waits on IPC. Writes are serialised so the last one wins.
 * A browser preview (no native core) falls back to one bounded localStorage
 * map, which is development-only and not the shipped persistence boundary.
 */
import { invoke } from '@tauri-apps/api/core';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import { isTauri } from './ipc';
import type { ReadingPosition } from './reading-position';

export interface StoredReading {
  position: ReadingPosition | null;
  /** Folded heading ids (document order, bounded natively). */
  folded: string[];
  /** Unix seconds of the last open; 0 = unknown. */
  opened: number;
}

const BROWSER_KEY = 'markdown-native-reading-state';
const BROWSER_LIMIT = 100;
const SESSION_LIMIT = 64;

const session = new Map<string, StoredReading | null>();
let writeQueue: Promise<void> = Promise.resolve();

function remember(key: string, value: StoredReading | null): void {
  session.delete(key);
  session.set(key, value);
  while (session.size > SESSION_LIMIT) {
    const oldest = session.keys().next().value;
    if (oldest === undefined) break;
    session.delete(oldest);
  }
}

/**
 * Session-cache key. Windows drive/UNC paths ignore case (as the native key
 * does); POSIX paths keep it, so `/a/Notes.md` and `/a/notes.md` stay apart.
 */
export function readingKey(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/');
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//') ? normalized.toLowerCase() : normalized;
}

function enqueue(work: () => Promise<unknown>): void {
  writeQueue = writeQueue
    .then(async () => {
      try {
        await work();
      } catch {
        // Remembering a reading position must never get in the reader's way.
      }
    })
    .catch(() => undefined);
}

function browserMap(): Record<string, StoredReading> {
  try {
    const parsed: unknown = JSON.parse(readBrowserSetting(BROWSER_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, StoredReading> : {};
  } catch {
    return {};
  }
}

function writeBrowserMap(map: Record<string, StoredReading>): void {
  const keys = Object.keys(map);
  for (const key of keys.slice(0, Math.max(0, keys.length - BROWSER_LIMIT))) delete map[key];
  writeBrowserSetting(BROWSER_KEY, JSON.stringify(map));
}

interface NativeEntry {
  position?: ReadingPosition | null;
  folded?: string[];
  opened?: number;
}

function fromNative(entry: NativeEntry | null): StoredReading | null {
  if (!entry) return null;
  const position = entry.position ?? null;
  return {
    position: position && Number.isFinite(position.fraction)
      ? { heading: position.heading ?? null, block: position.block ?? 0, ratio: position.ratio ?? 0, fraction: position.fraction }
      : null,
    folded: Array.isArray(entry.folded) ? entry.folded.filter((id): id is string => typeof id === 'string') : [],
    opened: typeof entry.opened === 'number' ? entry.opened : 0,
  };
}

/** What was remembered for this document, or null. Cached for the session. */
export async function loadReadingState(path: string): Promise<StoredReading | null> {
  const key = readingKey(path);
  if (!key) return null;
  if (session.has(key)) return session.get(key) ?? null;
  let value: StoredReading | null;
  try {
    value = isTauri
      ? fromNative(await invoke<NativeEntry | null>('get_reading_state', { key: path }))
      : fromNative(browserMap()[key] ?? null);
  } catch {
    value = null;
  }
  // A save that raced the load wins over the stale read.
  if (session.has(key)) return session.get(key) ?? null;
  remember(key, value);
  return value;
}

/** Replace the remembered position and folds. Nothing to remember removes the entry. */
export function saveReadingState(path: string, position: ReadingPosition | null, folded: readonly string[]): void {
  const key = readingKey(path);
  if (!key) return;
  const previous = session.get(key);
  const next: StoredReading | null = position || folded.length
    ? { position, folded: [...folded], opened: previous?.opened ?? 0 }
    : previous && previous.opened ? { position: null, folded: [], opened: previous.opened } : null;
  remember(key, next);
  if (isTauri) {
    enqueue(() => invoke('set_reading_state', { key: path, position, folded: [...folded] }));
    return;
  }
  const map = browserMap();
  delete map[key];
  if (next) map[key] = next;
  writeBrowserMap(map);
}

/** Note that the document was opened now (feeds "last opened" in the library). */
export function touchReadingState(path: string): void {
  const key = readingKey(path);
  if (!key) return;
  const previous = session.get(key);
  const opened = Math.floor(Date.now() / 1000);
  if (previous !== undefined) remember(key, { position: previous?.position ?? null, folded: previous?.folded ?? [], opened });
  if (isTauri) {
    enqueue(() => invoke('touch_reading_state', { key: path }));
    return;
  }
  const map = browserMap();
  const entry = map[key] ?? { position: null, folded: [], opened: 0 };
  delete map[key];
  map[key] = { ...entry, opened };
  writeBrowserMap(map);
}

/** Last-opened seconds for several paths (0 = unknown), in the same order. */
export async function loadOpenedTimes(paths: readonly string[]): Promise<number[]> {
  if (!paths.length) return [];
  try {
    if (isTauri) {
      const times = await invoke<number[]>('get_opened_times', { keys: [...paths] });
      return paths.map((_path, index) => (typeof times[index] === 'number' ? times[index]! : 0));
    }
    const map = browserMap();
    return paths.map((path) => map[readingKey(path)]?.opened ?? 0);
  } catch {
    return paths.map(() => 0);
  }
}

/** Test hook: forget the session cache and pending writes. */
export function resetReadingStoreForTests(): void {
  session.clear();
  writeQueue = Promise.resolve();
}

/** Test hook: wait for queued native writes. */
export function flushReadingWritesForTests(): Promise<void> {
  return writeQueue;
}
