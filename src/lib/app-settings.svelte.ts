import { getContext, setContext } from 'svelte';
import { isTauri } from './ipc';
import {
  persistAssetFolderSetting,
  persistCompatibilityTarget,
  persistEditingEnabledSetting,
} from './app-settings';
import { assetFolderSetting } from './asset-path';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import { clampScanDepth } from './invoke-error';
import { defaultSpellcheckLocale, SPELLCHECK_SETTING_KEY } from './spellcheck';
import type { CompatibilityTarget, MarkdownProfile, Theme } from './types';
import { normalizeStartupViewPreference, type StartupViewPreference } from './view-mode';

const THEME_KEY = 'markdown-native-theme';
const STARTUP_VIEW_KEY = 'markdown-native-startup-view';
const PROFILE_KEY = 'markdown-native-profile';
const COMPATIBILITY_KEY = 'markdown-native-compatibility-target';
const REMOTE_IMAGES_KEY = 'markdown-native-remote-images';
const ASSET_FOLDER_KEY = 'markdown-native-asset-folder';
const SCAN_DEPTH_KEY = 'markdown-native-scan-depth';
const EDITING_KEY = 'markdown-native-editing';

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
  theme = $state<Theme>((readBrowserSetting(THEME_KEY) as Theme) || 'system');
  startupView = $state<StartupViewPreference>(normalizeStartupViewPreference(readBrowserSetting(STARTUP_VIEW_KEY)));
  profile = $state<MarkdownProfile>(profileFromSetting(readBrowserSetting(PROFILE_KEY)));
  compatibilityTarget = $state<CompatibilityTarget>(compatibilityTargetFromSetting(readBrowserSetting(COMPATIBILITY_KEY)));
  remoteImages = $state(readBrowserSetting(REMOTE_IMAGES_KEY) !== 'false');
  spellcheck = $state(readBrowserSetting(SPELLCHECK_SETTING_KEY) !== 'false');
  assetFolder = $state(assetFolderSetting(readBrowserSetting(ASSET_FOLDER_KEY)));
  scanDepth = $state(clampScanDepth(Number(readBrowserSetting(SCAN_DEPTH_KEY) || '3')));
  /** Visual editing on/off. Opening a document turns it on without persisting. */
  editing = $state(readBrowserSetting(EDITING_KEY) !== 'false');
  /** False until the native store has been read (always true in a browser). */
  nativeReady = $state(!isTauri);
  readonly spellcheckLocale = defaultSpellcheckLocale();

  constructor() {
    this.applyTheme();
  }

  private applyTheme(): void {
    if (typeof document !== 'undefined') document.documentElement.dataset.theme = this.theme;
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.applyTheme();
    writeBrowserSetting(THEME_KEY, theme);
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

  setScanDepth(depth: number): number {
    const clamped = clampScanDepth(depth);
    this.scanDepth = clamped;
    writeBrowserSetting(SCAN_DEPTH_KEY, String(clamped));
    return clamped;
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
  }): void {
    this.assetFolder = values.assetFolder;
    this.compatibilityTarget = values.compatibilityTarget;
    if (typeof values.editingEnabled === 'boolean') {
      this.editing = values.editingEnabled;
      writeBrowserSetting(EDITING_KEY, values.editingEnabled ? 'true' : 'false');
    }
    this.nativeReady = true;
  }
}

export const APP_SETTINGS_CONTEXT = Symbol('markdown-desktop.app-settings');

export function provideAppSettings(store: AppSettingsStore = new AppSettingsStore()): AppSettingsStore {
  setContext(APP_SETTINGS_CONTEXT, store);
  return store;
}

export function useAppSettings(): AppSettingsStore {
  const store = getContext<AppSettingsStore | undefined>(APP_SETTINGS_CONTEXT);
  if (!store) throw new Error('AppSettingsStore context is not provided');
  return store;
}
