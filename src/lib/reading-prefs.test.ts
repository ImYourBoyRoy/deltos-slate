import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_PREFERENCES,
  nearestReadingSize,
  normalizeReadingPreferences,
  READING_FONTS,
  READING_MEASURES,
  READING_MIRROR_KEY,
  READING_SIZES,
  READING_VARS_MIRROR_KEY,
  readingCssVariables,
} from './reading-options';
import { ReadingPrefsStore } from './reading-prefs.svelte';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
});

describe('normalizeReadingPreferences', () => {
  it('returns the defaults for anything that is not an object', () => {
    for (const bad of [undefined, null, 'x', 3, [], true]) {
      expect(normalizeReadingPreferences(bad)).toEqual(DEFAULT_READING_PREFERENCES);
    }
  });

  it('repairs each field on its own', () => {
    expect(normalizeReadingPreferences({ font: 'comic', size: 9000, leading: 'relaxed', measure: 'huge', spacing: 7, justify: 'yes' })).toEqual({
      ...DEFAULT_READING_PREFERENCES,
      size: 150,
      leading: 'relaxed',
    });
    expect(normalizeReadingPreferences({ size: -4 }).size).toBe(85);
    expect(normalizeReadingPreferences({ size: 'big' }).size).toBe(100);
    expect(normalizeReadingPreferences({ justify: true }).justify).toBe(true);
  });

  it('snaps sizes to the nearest step', () => {
    expect(nearestReadingSize(104)).toBe(100);
    expect(nearestReadingSize(106)).toBe(110);
    expect(nearestReadingSize(Number.NaN)).toBe(100);
    expect(READING_SIZES).toContain(100);
  });
});

describe('readingCssVariables', () => {
  it('maps the defaults to the CSS defaults in tokens.css', () => {
    expect(readingCssVariables({ ...DEFAULT_READING_PREFERENCES })).toEqual({
      '--reader-font': 'var(--reader-font-system)',
      '--reader-size': '1rem',
      '--reader-leading': '1.7',
      '--reader-measure': '40',
      '--reader-para-gap': '1em',
      '--reader-align': 'start',
      '--reader-hyphens': 'manual',
    });
  });

  it('keeps every value inside what static/theme-boot.js accepts', () => {
    const accepted = /^[a-z0-9 .%()-]{1,64}$/i;
    for (const font of READING_FONTS) {
      for (const measure of READING_MEASURES) {
        for (const size of READING_SIZES) {
          const variables = readingCssVariables({ ...DEFAULT_READING_PREFERENCES, font: font.id, measure: measure.id, size, justify: true });
          for (const [name, value] of Object.entries(variables)) {
            expect(name).toMatch(/^--reader-[a-z-]+$/);
            expect(value).toMatch(accepted);
          }
        }
      }
    }
  });

  it('expresses size in rem so the OS font scale still applies', () => {
    expect(readingCssVariables({ ...DEFAULT_READING_PREFERENCES, size: 135 })['--reader-size']).toBe('1.35rem');
    expect(readingCssVariables({ ...DEFAULT_READING_PREFERENCES, size: 85 })['--reader-size']).toBe('0.85rem');
  });
});

describe('ReadingPrefsStore', () => {
  it('starts from the mirror and applies the variables to the page', () => {
    localStorage.setItem(READING_MIRROR_KEY, JSON.stringify({ font: 'literata', size: 120, measure: 'narrow', justify: true }));
    const store = new ReadingPrefsStore();
    expect(store.preferences).toMatchObject({ font: 'literata', size: 120, measure: 'narrow', justify: true, leading: 'standard' });
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--reader-font')).toBe('var(--reader-font-literata)');
    expect(style.getPropertyValue('--reader-size')).toBe('1.2rem');
    expect(style.getPropertyValue('--reader-measure')).toBe('33');
    expect(style.getPropertyValue('--reader-hyphens')).toBe('auto');
  });

  it('ignores a corrupt mirror', () => {
    localStorage.setItem(READING_MIRROR_KEY, '{not json');
    expect(new ReadingPrefsStore().isDefault).toBe(true);
  });

  it('writes both mirrors on every change and steps within the size range', () => {
    const store = new ReadingPrefsStore();
    expect(store.stepSize(1)).toBe(110);
    expect(store.stepSize(-1)).toBe(100);
    for (let index = 0; index < 20; index += 1) store.stepSize(-1);
    expect(store.size).toBe(85);
    expect(store.canDecreaseSize).toBe(false);
    expect(store.canIncreaseSize).toBe(true);
    for (let index = 0; index < 20; index += 1) store.stepSize(1);
    expect(store.size).toBe(150);
    expect(store.canIncreaseSize).toBe(false);
    store.setSpacing('loose');
    expect(JSON.parse(localStorage.getItem(READING_MIRROR_KEY) ?? '{}')).toMatchObject({ size: 150, spacing: 'loose' });
    expect(JSON.parse(localStorage.getItem(READING_VARS_MIRROR_KEY) ?? '{}')).toMatchObject({ '--reader-para-gap': '1.4em', '--reader-size': '1.5rem' });
  });

  it('rejects unknown ids instead of storing them, and resets to the defaults', () => {
    const store = new ReadingPrefsStore();
    store.setFont('comic' as never);
    store.setLeading('x' as never);
    expect(store.font).toBe('system');
    expect(store.leading).toBe('standard');
    store.setFont('atkinson');
    store.setJustify(true);
    expect(store.isDefault).toBe(false);
    store.reset();
    expect(store.isDefault).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--reader-align')).toBe('start');
  });
});
