/*
 * Pre-paint theme and reading-preference bootstrap (classic script, no imports,
 * runs synchronously from <head> before first paint so there is no flash of the
 * wrong theme or text size). It only reads the small localStorage mirror that
 * src/lib/themes.ts and src/lib/reading-prefs.svelte.ts keep in step with the
 * native settings store, which stays authoritative: the app corrects the mirror
 * as soon as native settings load.
 *
 * Keep THEME_IDS in step with src/lib/themes.ts (scripts/check-theme-parity.mjs
 * enforces it) and the mirror keys in step with those modules.
 */
(function () {
  var THEME_IDS = ['system', 'paper', 'sepia', 'mist', 'ink', 'slate', 'black', 'contrast-light', 'contrast-dark'];
  var LEGACY = { light: 'paper', dark: 'ink' };
  var root = document.documentElement;
  try {
    var theme = localStorage.getItem('markdown-native-theme');
    if (theme && Object.prototype.hasOwnProperty.call(LEGACY, theme)) theme = LEGACY[theme];
    if (THEME_IDS.indexOf(theme) < 0) theme = 'system';
    root.setAttribute('data-theme', theme);

    var raw = localStorage.getItem('markdown-native-reader-vars');
    var vars = raw ? JSON.parse(raw) : null;
    if (vars && typeof vars === 'object') {
      for (var key in vars) {
        if (!Object.prototype.hasOwnProperty.call(vars, key)) continue;
        var value = vars[key];
        // Only --reader-* custom properties, only simple values (numbers, lengths, keywords, var(--x)).
        if (/^--reader-[a-z-]+$/.test(key) && typeof value === 'string' && /^[a-z0-9 .%()-]{1,64}$/i.test(value)) {
          root.style.setProperty(key, value);
        }
      }
    }
  } catch (error) {
    // Storage can be unavailable or corrupt; the CSS defaults are a safe fallback.
    root.setAttribute('data-theme', 'system');
  }
})();
