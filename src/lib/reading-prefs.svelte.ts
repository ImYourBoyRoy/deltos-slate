import { persistAppSetting, readAppSetting } from './app-settings';
import { isTauri } from './ipc';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import {
  DEFAULT_READING_PREFERENCES,
  nearestReadingSize,
  normalizeReadingPreferences,
  oneOf,
  READING_FONTS,
  READING_LEADINGS,
  READING_MEASURES,
  READING_MIRROR_KEY,
  READING_SETTING_KEY,
  READING_SIZES,
  READING_SPACINGS,
  READING_VARS_MIRROR_KEY,
  readingCssVariables,
  type ReadingFontId,
  type ReadingLeadingId,
  type ReadingMeasureId,
  type ReadingPreferences,
  type ReadingSpacingId,
} from './reading-options';

/**
 * Reading preferences: the typeface, size, line height, measure (column
 * width), paragraph spacing and justification of the rendered document.
 *
 * They reach the page as CSS custom properties on <html> (`--reader-font`,
 * `--reader-size`, `--reader-leading`, `--reader-measure`, `--reader-para-gap`,
 * `--reader-align`, `--reader-hyphens`) that src/styles/markdown-view.css and
 * the phone layouts read, so desktop and phone share one mechanism and no pixel
 * value here defeats the OS font scale (sizes are rem-based, the measure is in
 * em of the text size). The vocabulary lives in reading-options.ts.
 *
 * Persistence: the native settings store (key `readingPrefs`, validated in
 * Rust) is authoritative. Two small localStorage mirrors make the next launch
 * paint correctly before native settings load: the preferences themselves (so
 * this store starts in the right state) and the resolved CSS variables (read by
 * static/theme-boot.js before first paint).
 */

function readMirror(): unknown {
  const raw = readBrowserSetting(READING_MIRROR_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Shared reading-preference state. A singleton (`readingPrefs`) because the
 * variables live on <html>; every setter applies the change to the page,
 * refreshes the mirrors and persists natively, so there is nothing to wire
 * per component. Phone and desktop layouts read the same CSS variables.
 */
export class ReadingPrefsStore {
  font = $state<ReadingFontId>(DEFAULT_READING_PREFERENCES.font);
  size = $state(DEFAULT_READING_PREFERENCES.size);
  leading = $state<ReadingLeadingId>(DEFAULT_READING_PREFERENCES.leading);
  measure = $state<ReadingMeasureId>(DEFAULT_READING_PREFERENCES.measure);
  spacing = $state<ReadingSpacingId>(DEFAULT_READING_PREFERENCES.spacing);
  justify = $state(DEFAULT_READING_PREFERENCES.justify);

  private touched = false;

  constructor() {
    this.assign(normalizeReadingPreferences(readMirror()));
    this.applyToDocument();
  }

  get preferences(): ReadingPreferences {
    return { font: this.font, size: this.size, leading: this.leading, measure: this.measure, spacing: this.spacing, justify: this.justify };
  }

  get canIncreaseSize(): boolean {
    return this.size < (READING_SIZES.at(-1) ?? 100);
  }

  get canDecreaseSize(): boolean {
    return this.size > (READING_SIZES[0] ?? 100);
  }

  get isDefault(): boolean {
    return JSON.stringify(this.preferences) === JSON.stringify(DEFAULT_READING_PREFERENCES);
  }

  private assign(prefs: ReadingPreferences): void {
    this.font = prefs.font;
    this.size = prefs.size;
    this.leading = prefs.leading;
    this.measure = prefs.measure;
    this.spacing = prefs.spacing;
    this.justify = prefs.justify;
  }

  private applyToDocument(): void {
    if (typeof document === 'undefined') return;
    const variables = readingCssVariables(this.preferences);
    const style = document.documentElement.style;
    for (const [name, value] of Object.entries(variables)) style.setProperty(name, value);
    writeBrowserSetting(READING_MIRROR_KEY, JSON.stringify(this.preferences));
    writeBrowserSetting(READING_VARS_MIRROR_KEY, JSON.stringify(variables));
  }

  private commit(): void {
    this.touched = true;
    this.applyToDocument();
    persistAppSetting(READING_SETTING_KEY, { ...this.preferences, schemaVersion: 1 });
  }

  setFont(font: ReadingFontId): void {
    this.font = oneOf(font, READING_FONTS, this.font);
    this.commit();
  }

  setSize(size: number): void {
    this.size = nearestReadingSize(size);
    this.commit();
  }

  /** Step to the next larger (or smaller) size; returns the size now in effect. */
  stepSize(direction: 1 | -1): number {
    const index = READING_SIZES.indexOf(this.size);
    const next = READING_SIZES[Math.min(READING_SIZES.length - 1, Math.max(0, (index < 0 ? READING_SIZES.indexOf(100) : index) + direction))] ?? this.size;
    this.setSize(next);
    return this.size;
  }

  setLeading(leading: ReadingLeadingId): void {
    this.leading = oneOf(leading, READING_LEADINGS, this.leading);
    this.commit();
  }

  setMeasure(measure: ReadingMeasureId): void {
    this.measure = oneOf(measure, READING_MEASURES, this.measure);
    this.commit();
  }

  setSpacing(spacing: ReadingSpacingId): void {
    this.spacing = oneOf(spacing, READING_SPACINGS, this.spacing);
    this.commit();
  }

  setJustify(justify: boolean): void {
    this.justify = justify;
    this.commit();
  }

  reset(): void {
    this.assign({ ...DEFAULT_READING_PREFERENCES });
    this.commit();
  }

  /**
   * Load the native copy (desktop) once at startup. A change the user already
   * made this session wins over the stored value, so a slow read cannot undo it.
   */
  async hydrate(): Promise<void> {
    if (!isTauri) return;
    const saved = await readAppSetting<unknown>(READING_SETTING_KEY);
    if (this.touched) return;
    if (saved === undefined) {
      // First run with native settings: carry over the mirror's preferences once.
      if (!this.isDefault) persistAppSetting(READING_SETTING_KEY, { ...this.preferences, schemaVersion: 1 });
      return;
    }
    this.assign(normalizeReadingPreferences(saved));
    this.applyToDocument();
  }
}

export * from './reading-options';

export const readingPrefs = new ReadingPrefsStore();

export function useReadingPrefs(): ReadingPrefsStore {
  return readingPrefs;
}
