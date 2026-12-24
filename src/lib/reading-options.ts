/**
 * Reading-preference vocabulary: option lists, defaults, normalisation of
 * untrusted values and the mapping to CSS custom properties. Pure data and
 * functions (no runes, no DOM) so the settings UI, the store, the Node
 * parity check and the tests all share one definition.
 *
 * Keep the id lists in step with `READING_*` in src-tauri/src/settings.rs
 * (scripts/check-theme-parity.mjs enforces it).
 */

export type ReadingFontId = 'system' | 'literata' | 'serif' | 'atkinson';
export type ReadingLeadingId = 'tight' | 'standard' | 'relaxed';
export type ReadingMeasureId = 'narrow' | 'comfortable' | 'wide' | 'full';
export type ReadingSpacingId = 'tight' | 'standard' | 'loose';

export interface ReadingPreferences {
  font: ReadingFontId;
  /** Percent of the base text size. */
  size: number;
  leading: ReadingLeadingId;
  measure: ReadingMeasureId;
  spacing: ReadingSpacingId;
  justify: boolean;
}

export const READING_FONTS = [
  { id: 'system', label: 'System sans', note: 'Your device’s interface typeface', cssVar: '--reader-font-system' },
  { id: 'literata', label: 'Literata', note: 'A serif drawn for long reading', cssVar: '--reader-font-literata' },
  { id: 'serif', label: 'System serif', note: 'Classic book-style serif', cssVar: '--reader-font-serif' },
  { id: 'atkinson', label: 'Atkinson Hyperlegible', note: 'Distinct letter shapes, easier at low vision', cssVar: '--reader-font-atkinson' },
] as const satisfies readonly { id: ReadingFontId; label: string; note: string; cssVar: string }[];

/** Selectable text sizes (percent). 100 is the default; the first and last are the limits. */
export const READING_SIZES: readonly number[] = [85, 92, 100, 110, 120, 135, 150];

export const READING_LEADINGS = [
  { id: 'tight', label: 'Compact', value: '1.5' },
  { id: 'standard', label: 'Standard', value: '1.7' },
  { id: 'relaxed', label: 'Relaxed', value: '1.9' },
] as const satisfies readonly { id: ReadingLeadingId; label: string; value: string }[];

/** Column width in em of the reading size (a unitless number in CSS), so it scales with the text. */
export const READING_MEASURES = [
  { id: 'narrow', label: 'Narrow', em: '33' },
  { id: 'comfortable', label: 'Comfortable', em: '40' },
  { id: 'wide', label: 'Wide', em: '52' },
  { id: 'full', label: 'Full width', em: '1000' },
] as const satisfies readonly { id: ReadingMeasureId; label: string; em: string }[];

export const READING_SPACINGS = [
  { id: 'tight', label: 'Tight', gap: '.65em' },
  { id: 'standard', label: 'Standard', gap: '1em' },
  { id: 'loose', label: 'Loose', gap: '1.4em' },
] as const satisfies readonly { id: ReadingSpacingId; label: string; gap: string }[];

export const DEFAULT_READING_PREFERENCES: Readonly<ReadingPreferences> = {
  font: 'system',
  size: 100,
  leading: 'standard',
  measure: 'comfortable',
  spacing: 'standard',
  justify: false,
};

export const READING_SETTING_KEY = 'readingPrefs';
/** localStorage mirrors: the preferences, and the resolved variables for static/theme-boot.js. */
export const READING_MIRROR_KEY = 'markdown-native-reader';
export const READING_VARS_MIRROR_KEY = 'markdown-native-reader-vars';

/** The id of the option matching `value`, else `fallback`. */
export function oneOf<T extends string>(value: unknown, options: readonly { id: T }[], fallback: T): T {
  return options.find((option) => option.id === value)?.id ?? fallback;
}

/** Snap any number to the nearest selectable size so a hand-edited value cannot escape the range. */
export function nearestReadingSize(value: unknown): number {
  const target = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_READING_PREFERENCES.size;
  return READING_SIZES.reduce((best, size) => (Math.abs(size - target) < Math.abs(best - target) ? size : best), READING_SIZES[0] ?? 100);
}

/** Rebuild preferences from untrusted input; every field falls back to its default independently. */
export function normalizeReadingPreferences(raw: unknown): ReadingPreferences {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const defaults = DEFAULT_READING_PREFERENCES;
  return {
    font: oneOf(source.font, READING_FONTS, defaults.font),
    size: source.size === undefined ? defaults.size : nearestReadingSize(source.size),
    leading: oneOf(source.leading, READING_LEADINGS, defaults.leading),
    measure: oneOf(source.measure, READING_MEASURES, defaults.measure),
    spacing: oneOf(source.spacing, READING_SPACINGS, defaults.spacing),
    justify: typeof source.justify === 'boolean' ? source.justify : defaults.justify,
  };
}

/** The CSS custom properties for a set of preferences. */
export function readingCssVariables(prefs: ReadingPreferences): Record<string, string> {
  const font = READING_FONTS.find((option) => option.id === prefs.font) ?? READING_FONTS[0];
  const leading = READING_LEADINGS.find((option) => option.id === prefs.leading) ?? READING_LEADINGS[1];
  const measure = READING_MEASURES.find((option) => option.id === prefs.measure) ?? READING_MEASURES[1];
  const spacing = READING_SPACINGS.find((option) => option.id === prefs.spacing) ?? READING_SPACINGS[1];
  return {
    '--reader-font': `var(${font.cssVar})`,
    '--reader-size': `${(prefs.size / 100).toFixed(3).replace(/\.?0+$/, '')}rem`,
    '--reader-leading': leading.value,
    '--reader-measure': measure.em,
    '--reader-para-gap': spacing.gap,
    '--reader-align': prefs.justify ? 'justify' : 'start',
    '--reader-hyphens': prefs.justify ? 'auto' : 'manual',
  };
}
