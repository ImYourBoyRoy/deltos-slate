import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyTheme,
  DEFAULT_THEME,
  isThemeId,
  LEGACY_THEME_IDS,
  normalizeThemeId,
  syncThemeColorMeta,
  themeDefinition,
  themeIsDark,
  THEME_GROUPS,
  THEMES,
} from './themes';

beforeEach(() => {
  document.head.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.removeProperty('--status-bar-color');
});

describe('theme catalogue', () => {
  it('has unique kebab-case ids, labels, descriptions and known groups', () => {
    expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length);
    for (const theme of THEMES) {
      expect(theme.id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.description.length).toBeGreaterThan(0);
      expect(THEME_GROUPS.some((group) => group.id === theme.group)).toBe(true);
    }
  });

  it('lists the groups contiguously so the picker order matches keyboard order', () => {
    const order = THEMES.map((theme) => theme.group);
    const collapsed = order.filter((group, index) => group !== order[index - 1]);
    expect(collapsed).toEqual(THEME_GROUPS.map((group) => group.id));
  });

  it('ships system, two light/dark defaults and a high-contrast pair', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual(expect.arrayContaining(['system', 'paper', 'ink', 'contrast-light', 'contrast-dark']));
    expect(themeDefinition('contrast-dark').scheme).toBe('dark');
    expect(themeDefinition('contrast-light').scheme).toBe('light');
  });
});

describe('normalizeThemeId', () => {
  it('accepts current ids, migrates legacy ids and falls back to system', () => {
    for (const theme of THEMES) expect(normalizeThemeId(theme.id)).toBe(theme.id);
    expect(normalizeThemeId('light')).toBe('paper');
    expect(normalizeThemeId('dark')).toBe('ink');
    expect(Object.keys(LEGACY_THEME_IDS).sort()).toEqual(['dark', 'light']);
    for (const bad of ['', 'neon', 'PAPER', 3, null, undefined, {}, '__proto__', 'constructor']) {
      expect(normalizeThemeId(bad)).toBe(DEFAULT_THEME);
    }
    expect(isThemeId('slate')).toBe(true);
    expect(isThemeId('toString')).toBe(false);
  });
});

describe('applyTheme', () => {
  it('sets data-theme, refreshes <meta name="theme-color"> and announces the change', () => {
    document.documentElement.style.setProperty('--status-bar-color', '#101112');
    const seen: string[] = [];
    document.addEventListener('markdown-desktop:themechange', (event) => seen.push((event as CustomEvent<{ theme: string }>).detail.theme), { once: true });
    applyTheme('slate');
    expect(document.documentElement.dataset.theme).toBe('slate');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#101112');
    expect(seen).toEqual(['slate']);
  });

  it('reuses an existing meta element and does nothing without the token', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#000000">';
    expect(syncThemeColorMeta()).toBeNull();
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#000000');
    document.documentElement.style.setProperty('--status-bar-color', ' #abcdef ');
    expect(syncThemeColorMeta()).toBe('#abcdef');
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });

  it('reports which themes render dark', () => {
    expect(themeIsDark('ink')).toBe(true);
    expect(themeIsDark('black')).toBe(true);
    expect(themeIsDark('paper')).toBe(false);
    expect(themeIsDark('contrast-light')).toBe(false);
  });
});
