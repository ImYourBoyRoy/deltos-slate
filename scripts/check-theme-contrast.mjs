#!/usr/bin/env node
// ./scripts/check-theme-contrast.mjs
/**
 * WCAG 2.2 contrast gate for the theme catalogue.
 *
 * Reads src/styles/themes.css, resolves every theme's literal colour tokens
 * (following `var(--x)` aliases inside the same theme) and asserts the pairs
 * the interface actually draws:
 *
 *   - body, heading, muted and subtle text on every surface they sit on  >= 4.5:1
 *   - text on the accent fill, on status fills, on the inverse (action) chip,
 *     on the selection and mirror-selection colours, and code text on the code surface        >= 4.5:1
 *   - accent, accent-strong, link and status colours used as text        >= 4.5:1
 *   - every syntax token on the code surface and on the panel            >= 4.5:1
 *   - focus ring and strong borders (UI component boundaries)            >= 3:1
 *
 * The high-contrast themes are held to AAA (7:1) for text pairs. Alpha tints
 * (accent wash) are composited over the surface they sit on before measuring.
 *
 *   node scripts/check-theme-contrast.mjs            summary, exit 1 on failure
 *   node scripts/check-theme-contrast.mjs --verbose  every pair and ratio
 *   pnpm themes:contrast
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

// ------------------------------------------------------------------ colour maths

/** @param {string} value @returns {{r:number,g:number,b:number,a:number}} */
export function parseColor(value) {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(String(value).trim());
  if (!hex) throw new Error(`not a literal #hex colour: "${value}"`);
  let digits = hex[1];
  if (digits.length === 3 || digits.length === 4) digits = [...digits].map((digit) => digit + digit).join('');
  if (digits.length !== 6 && digits.length !== 8) throw new Error(`bad hex colour length: "${value}"`);
  const channel = (index) => Number.parseInt(digits.slice(index, index + 2), 16);
  return { r: channel(0), g: channel(2), b: channel(4), a: digits.length === 8 ? channel(6) / 255 : 1 };
}

/** Composite a translucent colour over an opaque one (sRGB, like color-mix(in srgb, X p%, transparent)). */
export function composite(top, bottom) {
  const mix = (a, b) => Math.round(a * top.a + b * (1 - top.a));
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

export function relativeLuminance({ r, g, b }) {
  const lin = (channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two opaque colours (1..21). */
export function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// ------------------------------------------------------------------ CSS parsing

/** Strip comments, then collect every `selector { declarations }` rule (nested @media bodies included). */
export function parseRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of text.matchAll(pattern)) {
    const selector = match[1].trim();
    if (selector.startsWith('@')) continue;
    const declarations = new Map();
    for (const part of match[2].split(';')) {
      const colon = part.indexOf(':');
      if (colon < 0) continue;
      declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
    }
    rules.push({ selector, declarations });
  }
  return rules;
}

/**
 * Theme id -> token map. A rule belongs to a theme when its selector names
 * `data-theme='<id>'` (the `[data-theme-preview]` copy is ignored: it shares
 * the same declarations). The bare `:root` default is Ink.
 * @returns {Map<string, Map<string,string>>}
 */
export function extractThemes(css) {
  const themes = new Map();
  for (const { selector, declarations } of parseRules(css)) {
    const ids = new Set();
    for (const match of selector.matchAll(/:root\[data-theme=['"]([a-z-]+)['"]\]/g)) ids.add(match[1]);
    if (!ids.size) continue;
    // A rule that lists a theme AND plain `:root` is the default theme's block (ink).
    for (const id of ids) {
      const tokens = themes.get(id) ?? new Map();
      for (const [name, value] of declarations) if (name.startsWith('--') || name === 'color-scheme') tokens.set(name, value);
      themes.set(id, tokens);
    }
  }
  return themes;
}

/** Resolve `var(--x)` chains inside one theme; returns the final literal string. */
export function resolveToken(tokens, name, depth = 0) {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`token ${name} is not defined`);
  const alias = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(value);
  if (!alias) return value;
  if (depth > 8) throw new Error(`alias loop at ${name}`);
  return resolveToken(tokens, alias[1], depth + 1);
}

// ------------------------------------------------------------------ pair table

const TEXT_SURFACES = ['--app-bg', '--sidebar', '--panel', '--panel-2', '--raised'];
const SYNTAX = ['link', 'url', 'heading', 'keyword', 'literal', 'string', 'escape', 'type', 'property', 'meta'].map((name) => `--editor-${name}`);

/**
 * @typedef {{ fg: string, bg: string, min: number, label: string, text?: boolean, wash?: string }} Pair
 * `text` pairs are raised to AAA (7:1) for the high-contrast themes.
 * @returns {Pair[]}
 */
export function pairsFor() {
  /** @type {Pair[]} */
  const pairs = [];
  const text = (fg, bg, label = `${fg} on ${bg}`) => pairs.push({ fg, bg, min: 4.5, label, text: true });
  const ui = (fg, bg, label = `${fg} on ${bg}`) => pairs.push({ fg, bg, min: 3, label });

  for (const surface of TEXT_SURFACES) {
    text('--text', surface);
    text('--muted', surface);
  }
  for (const surface of ['--app-bg', '--sidebar', '--panel', '--panel-2']) text('--subtle', surface);
  text('--heading', '--app-bg');
  text('--heading', '--panel');
  text('--text', '--hover');
  text('--muted', '--hover');
  text('--text', '--code-bg');
  text('--code-text', '--code-bg');
  text('--heading', '--code-bg');
  text('--muted', '--code-bg');
  text('--text', '--sunken');
  text('--muted', '--sunken');

  text('--accent-contrast', '--accent', 'accent-contrast on accent fill');
  for (const surface of ['--app-bg', '--sidebar', '--panel', '--raised']) {
    text('--accent', surface);
    text('--link', surface);
  }
  text('--accent-strong', '--panel');
  pairs.push({ fg: '--accent-strong', bg: '--app-bg', min: 4.5, label: 'accent-strong on accent wash over app-bg', text: true, wash: '--accent' });
  pairs.push({ fg: '--accent-strong', bg: '--panel', min: 4.5, label: 'accent-strong on accent wash over panel', text: true, wash: '--accent' });
  text('--link', '--code-bg');

  for (const status of ['positive', 'warning', 'danger']) {
    text(`--${status}`, '--panel');
    text(`--${status}`, '--app-bg');
    text(`--${status}`, `--${status}-surface`);
    text('--text', `--${status}-surface`);
  }
  // Callout titles that have no status token of their own (markdown-view.css).
  for (const token of ['--editor-link', '--editor-string']) text(token, '--app-bg');
  text('--action-text', '--action-bg');
  text('--action-text', '--action-hover');
  text('--selection-text', '--selection-bg');
  text('--mirror-selection-text', '--mirror-selection-bg');

  // The Raw pane's mirror mark forces `--mirror-selection-text` over the syntax colours
  // (markdown-editor.css `.cm-mirror-selection, .cm-mirror-selection *`), so only that pair is checked.
  for (const token of SYNTAX) {
    text(token, '--code-bg');
    text(token, '--panel');
  }

  for (const surface of ['--app-bg', '--sidebar', '--panel', '--raised', '--sunken']) ui('--focus', surface, `focus ring on ${surface}`);
  for (const surface of ['--app-bg', '--sidebar', '--panel', '--raised']) ui('--border-strong', surface, `strong border on ${surface}`);
  ui('--table-head-line', '--panel', 'table header rule on panel');
  return pairs;
}

/**
 * Evaluate every pair for one theme.
 * @param {string} id
 * @param {Map<string,string>} tokens
 * @param {{ strict?: boolean }} [options] strict raises text pairs to 7:1 (high-contrast themes)
 */
export function evaluateTheme(id, tokens, options = {}) {
  const results = [];
  for (const pair of pairsFor()) {
    const min = options.strict && pair.text ? 7 : pair.min;
    try {
      let background = parseColor(resolveToken(tokens, pair.bg));
      if (pair.wash) {
        const wash = parseColor(resolveToken(tokens, pair.wash));
        background = composite({ ...wash, a: 0.12 }, background);
      }
      const foreground = parseColor(resolveToken(tokens, pair.fg));
      const ratio = contrastRatio(foreground, background);
      results.push({ theme: id, label: pair.label, fg: pair.fg, bg: pair.bg, ratio, min, ok: ratio + 1e-9 >= min });
    } catch (error) {
      results.push({ theme: id, label: pair.label, fg: pair.fg, bg: pair.bg, ratio: 0, min, ok: false, error: String(error.message ?? error) });
    }
  }
  return results;
}

/** Load the theme catalogue from src/lib/themes.ts (the Node tooling imports TypeScript directly). */
export async function loadCatalogue() {
  const module = await import(pathToFileURL(resolve(root, 'src/lib/themes.ts')).href);
  return module.THEMES;
}

/**
 * Check every concrete theme. `system` is covered through its Paper twin; its
 * block is compared token-for-token by check-theme-parity.mjs.
 * @returns {Promise<{ results: ReturnType<typeof evaluateTheme>, missing: string[] }>}
 */
export async function checkAllThemes(css = readFileSync(resolve(root, 'src/styles/themes.css'), 'utf8')) {
  const catalogue = await loadCatalogue();
  const themes = extractThemes(css);
  const results = [];
  const missing = [];
  for (const theme of catalogue) {
    if (theme.id === 'system') continue;
    const tokens = themes.get(theme.id);
    if (!tokens) {
      missing.push(theme.id);
      continue;
    }
    results.push(...evaluateTheme(theme.id, tokens, { strict: theme.group === 'contrast' }));
  }
  return { results, missing };
}

async function main() {
  const verbose = process.argv.includes('--verbose');
  const { results, missing } = await checkAllThemes();
  const failures = results.filter((result) => !result.ok);
  if (verbose) {
    for (const result of results) {
      console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${result.theme.padEnd(15)} ${result.ratio.toFixed(2).padStart(6)} (min ${result.min})  ${result.label}`);
    }
  }
  for (const id of missing) console.error(`theme "${id}" has no block in src/styles/themes.css`);
  for (const failure of failures) {
    console.error(`FAIL ${failure.theme}: ${failure.label} = ${failure.error ?? `${failure.ratio.toFixed(2)}:1`} (needs ${failure.min}:1)`);
  }
  const themeCount = new Set(results.map((result) => result.theme)).size;
  if (failures.length || missing.length) {
    console.error(`Theme contrast failed: ${failures.length} failing pair(s), ${missing.length} missing theme(s).`);
    process.exit(1);
  }
  console.log(`Theme contrast passed: ${results.length} pairs across ${themeCount} themes.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
