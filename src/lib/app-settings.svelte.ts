import { getContext, setContext } from 'svelte';
import { isTauri } from './ipc';
import {
  persistAssetFolderSetting,
  persistCompatibilityTarget,
  persistEditingEnabledSetting,
  persistOpenDocumentsInSetting,
  persistThemeSetting,
  readThemeSetting,
} from './app-settings';
import { assetFolderSetting } from './asset-path';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import { clampScanDepth } from './invoke-error';
import { normalizeOpenDocumentsIn, type OpenDocumentsIn } from './layout-policy';
import { readingPrefs } from './reading-prefs.svelte';
import { defaultSpellcheckLocale, SPELLCHECK_SETTING_KEY } from './spellcheck';
import { applyTheme, normalizeThemeId, THEME_MIRROR_KEY, type ThemeId } from './themes';
import type { CompatibilityTarget, MarkdownProfile } from './types';
import { normalizeStartupViewPreference, type StartupViewPreference } from './view-mode';

const STARTUP_VIEW_KEY = 'markdown-native-startup-view';
const PROFILE_KEY = 'markdown-native-profile';
const COMPATIBILITY_KEY = 'markdown-native-compatibility-target';
const REMOTE_IMAGES_KEY = 'markdown-native-remote-images';
const ASSET_FOLDER_KEY = 'markdown-native-asset-folder';
const SCAN_DEPTH_KEY = 'markdown-native-scan-depth';
const EDITING_KEY = 'markdown-native-editing';
const READER_KEYS_KEY = 'markdown-native-reader-keys';
const NEW_DOCUMENT_KEY = 'markdown-native-new-document-type';
const AUTOSAVE_KEY = 'markdown-native-autosave';
const OPEN_IN_KEY = 'markdown-native-open-in';

export function profileFromSetting(value: string | null): MarkdownProfile {
  return value === 'extended' || value === 'commonmarkStrict' ? value : 'github';
}

export function compatibilityTargetFromSetting(value: string | null): CompatibilityTarget {
  return value === 'none' ? 'none' : 'githubReadme';
}

/**
 * Application preferences. Each setter persists its own value, so no
 * component needs an `$effect` per setting and nothing is written when a
 * preference did not change. Native (desktop) preferences are written only
 * after the native store has been read (`nativeReady`), so a stale legacy
 * browser value can never overwrite a newer native one.
 */
export class AppSettingsStore {
  /** Chosen theme id (`system` follows the OS). Legacy `light`/`dark` values migrate to `paper`/`ink`. */
  theme = $state<ThemeId>(normalizeThemeId(readBrowserSetting(THEME_MIRROR_KEY)));
  startupView = $state<StartupViewPreference>(normalizeStartupViewPreference(readBrowserSetting(STARTUP_VIEW_KEY)));
  profile = $state<MarkdownProfile>(profileFromSetting(readBrowserSetting(PROFILE_KEY)));
  compatibilityTarget = $state<CompatibilityTarget>(compatibilityTargetFromSetting(readBrowserSetting(COMPATIBILITY_KEY)));
  remoteImages = $state(readBrowserSetting(REMOTE_IMAGES_KEY) !== 'false');
  spellcheck = $state(readBrowserSetting(SPELLCHECK_SETTING_KEY) !== 'false');
  assetFolder = $state(assetFolderSetting(readBrowserSetting(ASSET_FOLDER_KEY)));
  scanDepth = $state(clampScanDepth(Number(readBrowserSetting(SCAN_DEPTH_KEY) || '3')));
  /** Single-key reader shortcuts (Space, J, K, [ ], /, O ...); WCAG 2.1.4 lets users turn them off. */
  readerKeys = $state(readBrowserSetting(READER_KEYS_KEY) !== 'false');
  /** Save documents on their own while writing. */
  autosave = $state(readBrowserSetting(AUTOSAVE_KEY) !== 'false');
  /** File type suggested for new documents: one file with its images, or plain Markdown. */
  newDocumentType = $state<'slate' | 'md'>(readBrowserSetting(NEW_DOCUMENT_KEY) === 'md' ? 'md' : 'slate');
  /** Where opened documents start. Reader-first: reading unless the user chose editing. */
  openIn = $state<OpenDocumentsIn>(normalizeOpenDocumentsIn(readBrowserSetting(OPEN_IN_KEY)));
  /** Visual editing on/off. Starts on only when documents are set to open in editing. */
  editing = $state(normalizeOpenDocumentsIn(readBrowserSetting(OPEN_IN_KEY)) === 'editing' && readBrowserSetting(EDITING_KEY) !== 'false');
  /** False until the native store has been read (always true in a browser). */
  nativeReady = $state(!isTauri);
  readonly spellcheckLocale = defaultSpellcheckLocale();
  private themeTouched = false;

  constructor() {
    applyTheme(this.theme);
    void this.hydrateAppearance();
  }

  /**
   * Native settings are authoritative for appearance. The localStorage mirror
   * already painted the right theme and reading preferences; this reconciles
   * them with the stored values without overriding a choice made this session.
   */
  private async hydrateAppearance(): Promise<void> {
    try {
      const saved = await readThemeSetting();
      if (!this.themeTouched) {
        if (saved) this.adoptTheme(saved);
        else if (this.theme !== 'system') persistThemeSetting(this.theme);
      }
      await readingPrefs.hydrate();
    } catch {
      // Appearance falls back to the mirror; settings failures never block the editor.
    }
  }

  private adoptTheme(theme: ThemeId): void {
    this.theme = theme;
    applyTheme(theme);
    writeBrowserSetting(THEME_MIRROR_KEY, theme);
  }

  setTheme(theme: ThemeId): void {
    this.themeTouched = true;
    this.adoptTheme(normalizeThemeId(theme));
    persistThemeSetting(this.theme);
  }

  setStartupView(preference: StartupViewPreference): void {
    this.startupView = preference;
    writeBrowserSetting(STARTUP_VIEW_KEY, preference);
  }

  setProfile(profile: MarkdownProfile): void {
    this.profile = profile;
    writeBrowserSetting(PROFILE_KEY, profile);
  }

  setCompatibilityTarget(target: CompatibilityTarget): void {
    this.compatibilityTarget = target;
    writeBrowserSetting(COMPATIBILITY_KEY, target);
    if (this.nativeReady) persistCompatibilityTarget(target);
  }

  setRemoteImages(enabled: boolean): void {
    this.remoteImages = enabled;
    writeBrowserSetting(REMOTE_IMAGES_KEY, String(enabled));
  }

  setSpellcheck(enabled: boolean): void {
    this.spellcheck = enabled;
    writeBrowserSetting(SPELLCHECK_SETTING_KEY, String(enabled));
  }

  setAssetFolder(folder: string): void {
    const normalized = assetFolderSetting(folder);
    this.assetFolder = normalized;
    if (this.nativeReady) persistAssetFolderSetting(normalized);
  }

  setReaderKeys(enabled: boolean): void {
    this.readerKeys = enabled;
    writeBrowserSetting(READER_KEYS_KEY, String(enabled));
  }

  setAutosave(enabled: boolean): void {
    this.autosave = enabled;
    writeBrowserSetting(AUTOSAVE_KEY, String(enabled));
  }

  setNewDocumentType(type: 'slate' | 'md'): void {
    this.newDocumentType = type;
    writeBrowserSetting(NEW_DOCUMENT_KEY, type);
  }

  setScanDepth(depth: number): number {
    const clamped = clampScanDepth(depth);
    this.scanDepth = clamped;
    writeBrowserSetting(SCAN_DEPTH_KEY, String(clamped));
    return clamped;
  }

  setOpenIn(value: OpenDocumentsIn): void {
    this.openIn = normalizeOpenDocumentsIn(value);
    writeBrowserSetting(OPEN_IN_KEY, this.openIn);
    if (this.nativeReady) persistOpenDocumentsInSetting(this.openIn);
  }

  /** User toggled editing: remember it across launches. */
  setEditingPreference(enabled: boolean): void {
    this.editing = enabled;
    writeBrowserSetting(EDITING_KEY, enabled ? 'true' : 'false');
    persistEditingEnabledSetting(enabled);
  }

  /** Apply values read from the native store without writing them back. */
  applyNative(values: {
    assetFolder: string;
    compatibilityTarget: CompatibilityTarget;
    editingEnabled?: boolean | undefined;
    openIn?: OpenDocumentsIn | undefined;
  }): void {
    this.assetFolder = values.assetFolder;
    this.compatibilityTarget = values.compatibilityTarget;
    if (values.openIn) {
      this.openIn = values.openIn;
      writeBrowserSetting(OPEN_IN_KEY, values.openIn);
    }
    if (this.openIn === 'reading') {
      this.editing = false;
    } else if (typeof values.editingEnabled === 'boolean') {
      this.editing = values.editingEnabled;
      writeBrowserSetting(EDITING_KEY, values.editingEnabled ? 'true' : 'false');
    }
    this.nativeReady = true;
  }
}

export const APP_SETTINGS_CONTEXT = Symbol('deltos-slate.app-settings');

export function provideAppSettings(store: AppSettingsStore = new AppSettingsStore()): AppSettingsStore {
  setContext(APP_SETTINGS_CONTEXT, store);
  return store;
}

export function useAppSettings(): AppSettingsStore {
  const store = getContext<AppSettingsStore | undefined>(APP_SETTINGS_CONTEXT);
  if (!store) throw new Error('AppSettingsStore context is not provided');
  return store;
}
