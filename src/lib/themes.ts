/**
 * Theme catalogue and the one place that applies a theme to the document.
 *
 * Colour values live ONLY in src/styles/themes.css (one block per theme,
 * keyed by `html[data-theme="<id>"]`). This module owns the ids, the labels
 * and groups the settings picker shows, legacy-id migration, the tiny
 * localStorage mirror that lets static/theme-boot.js set the theme before
 * first paint, and the `<meta name="theme-color">` that follows the theme.
 * `scripts/check-theme-parity.mjs` keeps this list, themes.css, the boot
 * script, the Rust validation in src-tauri/src/settings.rs and the docs in
 * step; `scripts/check-theme-contrast.mjs` checks every theme against
 * WCAG 2.2 AA.
 *
 * Keep this file free of TypeScript-only runtime syntax (no enums or
 * namespaces): the Node tooling imports it directly.
 */

export type ThemeGroup = 'system' | 'light' | 'dark' | 'contrast';

export interface ThemeDefinition {
  /** Stable id persisted in settings and used in `html[data-theme]`. */
  readonly id: string;
  /** Short label shown in the picker. */
  readonly label: string;
  /** One quiet line that explains when to choose it. */
  readonly description: string;
  readonly group: ThemeGroup;
  /** `color-scheme` the theme declares (`system` follows the OS pair). */
  readonly scheme: 'light' | 'dark' | 'system';
}

export const THEMES = [
  { id: 'system', label: 'System', description: 'Follows your device: Mist by day, Slate at night.', group: 'system', scheme: 'system' },
  { id: 'paper', label: 'Paper', description: 'Warm off-white with soft ink.', group: 'light', scheme: 'light' },
  { id: 'sepia', label: 'Sepia', description: 'Warm cream pages for long reading sessions.', group: 'light', scheme: 'light' },
  { id: 'mist', label: 'Mist', description: 'Cool, quiet grey-blue. The default light theme.', group: 'light', scheme: 'light' },
  { id: 'ink', label: 'Ink', description: 'Warm charcoal.', group: 'dark', scheme: 'dark' },
  { id: 'slate', label: 'Slate', description: 'Cool blue-grey. The default dark theme.', group: 'dark', scheme: 'dark' },
  { id: 'black', label: 'Black', description: 'True black for OLED screens.', group: 'dark', scheme: 'dark' },
  { id: 'contrast-light', label: 'High contrast light', description: 'Black on white with strong borders (AAA text contrast).', group: 'contrast', scheme: 'light' },
  { id: 'contrast-dark', label: 'High contrast dark', description: 'White on black with strong borders (AAA text contrast).', group: 'contrast', scheme: 'dark' },
] as const satisfies readonly ThemeDefinition[];

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'system';
/** Themes the `system` choice resolves to (also the CSS defaults). */
export const SYSTEM_LIGHT_THEME: ThemeId = 'mist';
export const SYSTEM_DARK_THEME: ThemeId = 'slate';

export const THEME_GROUPS: readonly { id: ThemeGroup; label: string }[] = [
  { id: 'system', label: 'Automatic' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'contrast', label: 'High contrast' },
];

/** Ids written by earlier versions, mapped to their successors. */
export const LEGACY_THEME_IDS: Readonly<Record<string, ThemeId>> = { light: 'paper', dark: 'ink' };

/** localStorage mirror read by static/theme-boot.js before first paint. */
export const THEME_MIRROR_KEY = 'markdown-native-theme';

const THEME_IDS: ReadonlySet<string> = new Set(THEMES.map((theme) => theme.id));

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && THEME_IDS.has(value);
}

/** Accept current ids, migrate legacy ones, and fall back to `system` for anything else. */
export function normalizeThemeId(value: unknown): ThemeId {
  if (typeof value !== 'string') return DEFAULT_THEME;
  if (isThemeId(value)) return value;
  // Own keys only: a stored "constructor" or "__proto__" must not resolve through the prototype chain.
  return Object.hasOwn(LEGACY_THEME_IDS, value) ? (LEGACY_THEME_IDS[value] ?? DEFAULT_THEME) : DEFAULT_THEME;
}

export function themeDefinition(id: string): ThemeDefinition {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

function colorSchemeQuery(): MediaQueryList | null {
  try {
    return typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  } catch {
    return null;
  }
}

/** Whether `id` currently renders dark (resolving `system` through the OS preference). */
export function themeIsDark(id: ThemeId): boolean {
  const scheme = themeDefinition(id).scheme;
  if (scheme === 'system') return colorSchemeQuery()?.matches ?? true;
  return scheme === 'dark';
}

/** Whether the theme now applied to the document is dark. */
export function isDarkTheme(): boolean {
  const applied = THEMES.find((theme) => theme.id === document.documentElement.dataset.theme);
  return themeIsDark(applied?.id ?? 'system');
}

/**
 * Keep `<meta name="theme-color">` in step with the active theme. Android
 * system bars and mobile browsers read it; the native Android layer can read
 * `--status-bar-color` from the same computed style.
 */
export function syncThemeColorMeta(): string | null {
  if (typeof document === 'undefined') return null;
  const color = getComputedStyle(document.documentElement).getPropertyValue('--status-bar-color').trim();
  if (!color) return null;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  meta.content = color;
  return color;
}

let watchingSystem = false;

/**
 * Apply a theme to the document: `html[data-theme]`, the theme-color meta, and a
 * `deltos-slate:themechange` event so consumers that bake colours in (Mermaid
 * diagrams) can refresh. The localStorage mirror for the next launch is written by
 * the settings store.
 */
export function applyTheme(id: ThemeId): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = id;
  syncThemeColorMeta();
  document.dispatchEvent(new CustomEvent('deltos-slate:themechange', { detail: { theme: id } }));
  if (!watchingSystem) {
    watchingSystem = true;
    // `system` is resolved by CSS; the meta colour, diagrams and dark/light
    // pictures need a nudge when the OS flips.
    colorSchemeQuery()?.addEventListener?.('change', () => {
      syncThemeColorMeta();
      if (document.documentElement.dataset.theme === 'system') {
        document.dispatchEvent(new CustomEvent('deltos-slate:themechange', { detail: { theme: 'system' } }));
      }
    });
  }
}
