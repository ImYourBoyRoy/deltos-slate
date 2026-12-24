import { getAppSetting, getRecentDocuments, isTauri, setAppSetting, setRecentDocuments } from './ipc';
import { assetFolderSetting } from './asset-path';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import { normalizeOpenDocumentsIn, type OpenDocumentsIn } from './layout-policy';
import { normalizeThemeId, type ThemeId } from './themes';
import type { CompatibilityTarget } from './types';

/**
 * Non-secret application preferences are owned by the native settings store
 * (typed commands with a fixed key list, per-key validation, and size caps).
 * The webview no longer has a generic file-writing plugin. The browser
 * fallback is intentionally limited to development/preview usage; it is not
 * the shipped desktop settings boundary.
 */
/** File the previous store plugin wrote; native code migrates it on first run. */
const STORE_PATH = 'markdown-desktop-settings.json';
const ASSET_FOLDER_KEY = 'assetFolder';
const LEGACY_ASSET_FOLDER_KEY = 'markdown-native-asset-folder';
const COMPATIBILITY_TARGET_KEY = 'compatibilityTarget';
const RECENT_DOCUMENTS_KEY = 'recentDocuments';
const EDITING_ENABLED_KEY = 'editingEnabled';
const THEME_SETTING_KEY = 'theme';
const OPEN_IN_KEY = 'openIn';
const BROWSER_SETTING_PREFIX = 'markdown-native-setting:';

let nativeWriteQueue: Promise<void> = Promise.resolve();

/** Run native writes strictly in order so the last setting wins. */
function queueNativeWrite(write: () => Promise<unknown>): void {
  nativeWriteQueue = nativeWriteQueue
    .then(async () => {
      try {
        await write();
      } catch {
        // A settings failure must not prevent the editor from working.
      }
    })
    .catch(() => undefined);
}

function legacyAssetFolder(): string | null {
  return readBrowserSetting(LEGACY_ASSET_FOLDER_KEY);
}

function readBrowserJson<T>(key: string): T | undefined {
  const value = readBrowserSetting(`${BROWSER_SETTING_PREFIX}${key}`);
  if (!value) return undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

/** Read a non-secret app setting through the native settings boundary. */
export async function readAppSetting<T>(key: string): Promise<T | undefined> {
  if (!isTauri) return readBrowserJson<T>(key);
  try {
    return (await getAppSetting<T>(key)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Persist a non-secret app setting without allowing writes to race. */
export function persistAppSetting(key: string, value: unknown): void {
  if (!isTauri) {
    try {
      writeBrowserSetting(`${BROWSER_SETTING_PREFIX}${key}`, JSON.stringify(value));
    } catch {
      // Browser fallback is best effort for Vite previews and tests.
    }
    return;
  }
  queueNativeWrite(() => setAppSetting(key, value));
}

function normalizeCompatibilityTarget(value: unknown): CompatibilityTarget {
  return value === 'none' ? 'none' : 'githubReadme';
}

/** Read the advisory compatibility target without changing the renderer profile. */
export async function readCompatibilityTarget(): Promise<CompatibilityTarget> {
  const browserFallback = normalizeCompatibilityTarget(readBrowserSetting('markdown-native-compatibility-target'));
  const saved = await readAppSetting<unknown>(COMPATIBILITY_TARGET_KEY);
  return normalizeCompatibilityTarget(saved ?? browserFallback);
}

/** Persist the advisory target through the same native/browser settings boundary. */
export function persistCompatibilityTarget(value: CompatibilityTarget): void {
  persistAppSetting(COMPATIBILITY_TARGET_KEY, normalizeCompatibilityTarget(value));
}

/** Read the bounded list of recently opened Markdown paths. */
export async function readRecentDocumentPaths(): Promise<string[]> {
  if (isTauri) {
    try {
      return await getRecentDocuments();
    } catch {
      return [];
    }
  }
  const saved = await readAppSetting<unknown>(RECENT_DOCUMENTS_KEY);
  return Array.isArray(saved) ? saved.filter((value): value is string => typeof value === 'string') : [];
}

/**
 * Persist recent paths. In the desktop app the native list is authoritative:
 * this can reorder or remove entries but never add a path native code did not
 * record when the user opened it.
 */
export function persistRecentDocumentPaths(paths: readonly string[]): void {
  if (isTauri) {
    queueNativeWrite(() => setRecentDocuments(paths));
    return;
  }
  persistAppSetting(RECENT_DOCUMENTS_KEY, [...paths]);
}

/**
 * Read the theme saved by the native settings store. `undefined` means none is
 * stored (first run, or the stored id failed native validation), which callers
 * treat as "keep the local mirror". Only desktop/Android builds read it: the
 * browser fallback keeps the theme in the localStorage mirror alone.
 */
export async function readThemeSetting(): Promise<ThemeId | undefined> {
  if (!isTauri) return undefined;
  const saved = await readAppSetting<unknown>(THEME_SETTING_KEY);
  return typeof saved === 'string' ? normalizeThemeId(saved) : undefined;
}

/** Persist the chosen theme natively (the localStorage mirror is written by the settings store). */
export function persistThemeSetting(theme: ThemeId): void {
  if (!isTauri) return;
  persistAppSetting(THEME_SETTING_KEY, theme);
}

/** Read where documents open (reading or editing view); `undefined` when nothing valid is stored. */
export async function readOpenDocumentsInSetting(): Promise<OpenDocumentsIn | undefined> {
  const saved = await readAppSetting<unknown>(OPEN_IN_KEY);
  return saved === 'reading' || saved === 'editing' ? saved : undefined;
}

/** Persist where documents open. */
export function persistOpenDocumentsInSetting(value: OpenDocumentsIn): void {
  persistAppSetting(OPEN_IN_KEY, normalizeOpenDocumentsIn(value));
}

/** Read whether visual editing should start enabled for newly opened documents. */
export async function readEditingEnabledSetting(): Promise<boolean | undefined> {
  const saved = await readAppSetting<unknown>(EDITING_ENABLED_KEY);
  return typeof saved === 'boolean' ? saved : undefined;
}

/** Persist the user's visual editing preference across sessions. */
export function persistEditingEnabledSetting(value: boolean): void {
  persistAppSetting(EDITING_ENABLED_KEY, value);
}

/**
 * Read the document-relative asset folder. A legacy browser value is used
 * only when the native store has no value yet, which makes upgrading from
 * the earlier preview build non-destructive.
 */
export async function readAssetFolderSetting(): Promise<string> {
  const fallback = assetFolderSetting(legacyAssetFolder());
  if (!isTauri) return fallback;

  try {
    const saved = await getAppSetting<unknown>(ASSET_FOLDER_KEY);
    if (typeof saved === 'string') return assetFolderSetting(saved);

    const migrated = assetFolderSetting(fallback);
    await setAppSetting(ASSET_FOLDER_KEY, migrated);
    return migrated;
  } catch {
    // A settings-store failure must not prevent the editor from opening. The
    // native asset commands still validate the setting independently.
    return fallback;
  }
}

/** Persist a validated asset folder without allowing concurrent writes to
 * reorder the user's last setting. */
export function persistAssetFolderSetting(value: string): void {
  const safeValue = assetFolderSetting(value);
  if (!isTauri) {
    writeBrowserSetting(LEGACY_ASSET_FOLDER_KEY, safeValue);
    return;
  }
  queueNativeWrite(() => setAppSetting(ASSET_FOLDER_KEY, safeValue));
}

export const appSettingsStorePath = STORE_PATH;
