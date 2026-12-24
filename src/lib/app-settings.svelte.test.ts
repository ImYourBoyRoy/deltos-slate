import { beforeEach, describe, expect, it } from 'vitest';
import {
  AppSettingsStore,
  compatibilityTargetFromSetting,
  profileFromSetting,
} from './app-settings.svelte';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('settings parsing', () => {
  it('falls back to safe defaults', () => {
    expect(profileFromSetting(null)).toBe('github');
    expect(profileFromSetting('bogus')).toBe('github');
    expect(profileFromSetting('extended')).toBe('extended');
    expect(profileFromSetting('commonmarkStrict')).toBe('commonmarkStrict');
    expect(compatibilityTargetFromSetting('none')).toBe('none');
    expect(compatibilityTargetFromSetting('x')).toBe('githubReadme');
  });
});

describe('AppSettingsStore', () => {
  it('reads persisted browser values at construction and applies the theme', () => {
    localStorage.setItem('markdown-native-theme', 'slate');
    localStorage.setItem('markdown-native-profile', 'extended');
    localStorage.setItem('markdown-native-remote-images', 'false');
    localStorage.setItem('markdown-native-scan-depth', '99');
    const settings = new AppSettingsStore();
    expect(settings.theme).toBe('slate');
    expect(document.documentElement.dataset.theme).toBe('slate');
    expect(settings.profile).toBe('extended');
    expect(settings.remoteImages).toBe(false);
    expect(settings.scanDepth).toBeLessThanOrEqual(12);
  });

  it('migrates legacy theme ids and falls back to system for unknown ones', () => {
    localStorage.setItem('markdown-native-theme', 'dark');
    expect(new AppSettingsStore().theme).toBe('ink');
    expect(document.documentElement.dataset.theme).toBe('ink');
    localStorage.setItem('markdown-native-theme', 'light');
    expect(new AppSettingsStore().theme).toBe('paper');
    localStorage.setItem('markdown-native-theme', 'neon');
    expect(new AppSettingsStore().theme).toBe('system');
    expect(document.documentElement.dataset.theme).toBe('system');
  });

  it('keeps <meta name="theme-color"> in step with the shell colour token', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#000000">';
    document.documentElement.style.setProperty('--status-bar-color', '#f2efe8');
    const settings = new AppSettingsStore();
    settings.setTheme('paper');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#f2efe8');
    document.documentElement.style.removeProperty('--status-bar-color');
    document.head.innerHTML = '';
  });

  it('persists a setting only from its own change handler', () => {
    const settings = new AppSettingsStore();
    expect(localStorage.getItem('markdown-native-theme')).toBeNull();
    settings.setTheme('sepia');
    expect(localStorage.getItem('markdown-native-theme')).toBe('sepia');
    expect(document.documentElement.dataset.theme).toBe('sepia');
    settings.setProfile('commonmarkStrict');
    expect(localStorage.getItem('markdown-native-profile')).toBe('commonmarkStrict');
    settings.setSpellcheck(false);
    expect(localStorage.getItem('markdown-native-spellcheck')).toBe('false');
    settings.setStartupView('split');
    expect(localStorage.getItem('markdown-native-startup-view')).toBe('split');
    expect(settings.setScanDepth(0)).toBeGreaterThanOrEqual(1);
  });

  it('does not write native-backed settings before the native store was read', () => {
    const settings = new AppSettingsStore();
    settings.nativeReady = false;
    settings.setCompatibilityTarget('none');
    settings.setAssetFolder('docs/media');
    expect(localStorage.getItem('markdown-native-setting:compatibilityTarget')).toBeNull();
    expect(localStorage.getItem('markdown-native-asset-folder')).toBeNull();
    expect(settings.compatibilityTarget).toBe('none');
    expect(settings.assetFolder).toBe('docs/media');
    settings.applyNative({ assetFolder: 'assets', compatibilityTarget: 'githubReadme', editingEnabled: false });
    expect(settings.nativeReady).toBe(true);
    expect(settings.editing).toBe(false);
    expect(localStorage.getItem('markdown-native-asset-folder')).toBeNull();
    settings.setAssetFolder('docs/media');
    expect(localStorage.getItem('markdown-native-asset-folder')).toBe('docs/media');
    settings.setCompatibilityTarget('none');
    expect(localStorage.getItem('markdown-native-setting:compatibilityTarget')).toBe('"none"');
  });

  it('keeps the editing preference separate from transient editing state', () => {
    const settings = new AppSettingsStore();
    settings.editing = false;
    expect(localStorage.getItem('markdown-native-editing')).toBeNull();
    settings.setEditingPreference(true);
    expect(localStorage.getItem('markdown-native-editing')).toBe('true');
    expect(localStorage.getItem('markdown-native-setting:editingEnabled')).toBe('true');
  });
});
