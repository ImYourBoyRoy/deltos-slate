#!/usr/bin/env node
// ./scripts/check-theme-parity.mjs
/**
 * Cross-checks the theme and reading-preference vocabulary across every place
 * that has to agree, so adding a theme in one file and forgetting another
 * fails CI instead of shipping a picker entry that renders nothing.
 *
 *   src/lib/themes.ts            catalogue: ids, labels, groups, legacy ids
 *   src/styles/themes.css        one token block per theme (+ preview selector)
 *   static/theme-boot.js         pre-paint id list, legacy map, mirror keys
 *   src-tauri/src/settings.rs    native validation of `theme` / `readingPrefs`
 *   src/lib/reading-options.ts   reading vocabulary shared with Rust
 *   docs/THEMES.md               the documented catalogue
 *   src/styles/fonts.css         bundled font files and their licences
 *
 *   node scripts/check-theme-parity.mjs     (pnpm themes:check)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractThemes, parseRules } from './check-theme-contrast.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const defaultRoot = resolve(here, '..');

const read = (root, path) => readFileSync(resolve(root, path), 'utf8');
const sameSet = (a, b) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((item) => b.includes(item));
const quoted = (text) => [...text.matchAll(/"([^"]*)"/g)].map((match) => match[1]);

/** `const NAME: &[&str] = &[ "a", "b" ];` -> ["a","b"] */
export function rustStringList(source, name) {
  const match = new RegExp(`const\\s+${name}\\s*:[^=]*=\\s*&\\[([\\s\\S]*?)\\];`).exec(source);
  return match ? quoted(match[1]) : null;
}

/** `const LEGACY: &[(&str, &str)] = &[("light", "paper"), ...];` -> { light: 'paper' } */
export function rustPairs(source, name) {
  const match = new RegExp(`const\\s+${name}\\s*:[^=]*=\\s*&\\[([\\s\\S]*?)\\];`).exec(source);
  if (!match) return null;
  const pairs = {};
  for (const pair of match[1].matchAll(/\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/g)) pairs[pair[1]] = pair[2];
  return pairs;
}

/** `const NAME: RangeInclusive<i64> = 70..=200;` -> [70, 200] */
export function rustRange(source, name) {
  const match = new RegExp(`const\\s+${name}\\s*:[^=]*=\\s*(\\d+)\\.\\.=(\\d+)`).exec(source);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * Run every check against a repository root.
 * @param {string} [root]
 * @returns {Promise<string[]>} human-readable problems (empty when everything agrees)
 */
export async function checkParity(root = defaultRoot) {
  const errors = [];
  const fail = (message) => errors.push(message);
  const load = (path) => import(`${pathToFileURL(resolve(root, path)).href}?t=${Date.now()}`);

  const { THEMES, LEGACY_THEME_IDS, THEME_MIRROR_KEY, THEME_GROUPS, DEFAULT_THEME } = await load('src/lib/themes.ts');
  const reading = await load('src/lib/reading-options.ts');
  const ids = THEMES.map((theme) => theme.id);
  const concrete = ids.filter((id) => id !== 'system');

  // ---- catalogue sanity
  if (new Set(ids).size !== ids.length) fail('themes.ts: duplicate theme ids');
  if (!ids.includes(DEFAULT_THEME)) fail(`themes.ts: DEFAULT_THEME "${DEFAULT_THEME}" is not in the catalogue`);
  for (const theme of THEMES) {
    if (!/^[a-z]+(?:-[a-z]+)*$/.test(theme.id)) fail(`themes.ts: id "${theme.id}" must be lower-case kebab-case`);
    if (!theme.label.trim() || !theme.description.trim()) fail(`themes.ts: "${theme.id}" needs a label and a description`);
    if (!THEME_GROUPS.some((group) => group.id === theme.group)) fail(`themes.ts: "${theme.id}" uses unknown group "${theme.group}"`);
  }
  for (const [legacy, target] of Object.entries(LEGACY_THEME_IDS)) {
    if (!concrete.includes(target)) fail(`themes.ts: legacy id "${legacy}" maps to unknown theme "${target}"`);
    if (ids.includes(legacy)) fail(`themes.ts: legacy id "${legacy}" is also a current id`);
  }

  // ---- themes.css
  const css = read(root, 'src/styles/themes.css');
  const blocks = extractThemes(css);
  const cssIds = [...blocks.keys()];
  for (const id of ids) if (!blocks.has(id)) fail(`themes.css: no block for theme "${id}"`);
  for (const id of cssIds) if (!ids.includes(id)) fail(`themes.css: block for "${id}" is not in the catalogue`);
  const previewIds = new Set([...css.matchAll(/\[data-theme-preview=['"]([a-z-]+)['"]\]/g)].map((match) => match[1]));
  for (const id of concrete) if (!previewIds.has(id)) fail(`themes.css: no [data-theme-preview="${id}"] selector (the Settings swatch needs it)`);

  const vocabulary = blocks.get('slate');
  if (vocabulary) {
    const required = [...vocabulary.keys()].filter((name) => name.startsWith('--'));
    for (const [id, tokens] of blocks) {
      const missing = required.filter((name) => !tokens.has(name));
      const extra = [...tokens.keys()].filter((name) => name.startsWith('--') && !vocabulary.has(name));
      if (missing.length) fail(`themes.css: "${id}" is missing ${missing.join(', ')}`);
      if (extra.length) fail(`themes.css: "${id}" defines tokens the default theme lacks: ${extra.join(', ')}`);
      if (!tokens.has('color-scheme')) fail(`themes.css: "${id}" does not declare color-scheme`);
      for (const [name, value] of tokens) {
        if (name.startsWith('--') && !/^(#[0-9a-f]{3,8}|var\(--[a-z0-9-]+\))$/i.test(value)) {
          fail(`themes.css: "${id}" ${name}: ${value} must be a literal #hex colour (or a var() alias)`);
        }
      }
      const scheme = THEMES.find((theme) => theme.id === id)?.scheme;
      if (scheme && scheme !== 'system' && tokens.get('color-scheme') !== scheme) {
        fail(`themes.css: "${id}" color-scheme is ${tokens.get('color-scheme')} but the catalogue says ${scheme}`);
      }
    }
    // `system` repeats Paper for light operating systems.
    const light = blocks.get('mist');
    const system = blocks.get('system');
    if (light && system) {
      for (const [name, value] of light) {
        if (system.get(name) !== value) fail(`themes.css: system ${name} (${system.get(name)}) differs from mist (${value})`);
      }
    }
  } else {
    fail('themes.css: the default (slate) block is missing');
  }
  // The bare :root rule must be the default theme, so an unknown id renders Ink.
  const rootRule = parseRules(css).find((rule) => rule.selector.split(',').some((part) => part.trim() === ':root'));
  if (!rootRule || !/data-theme=['"]slate['"]/.test(rootRule.selector)) fail('themes.css: the bare ":root" selector must share the slate block');

  // ---- static/theme-boot.js
  const boot = read(root, 'static/theme-boot.js');
  const bootIds = quoted(/var THEME_IDS = \[([^\]]*)\]/.exec(boot)?.[1]?.replaceAll("'", '"') ?? '');
  if (!sameSet(bootIds, ids)) fail(`theme-boot.js: THEME_IDS [${bootIds}] differ from the catalogue [${ids}]`);
  const bootLegacy = Object.fromEntries([...(/var LEGACY = \{([^}]*)\}/.exec(boot)?.[1] ?? '').matchAll(/(\w+)\s*:\s*'([\w-]+)'/g)].map((match) => [match[1], match[2]]));
  if (JSON.stringify(bootLegacy) !== JSON.stringify(LEGACY_THEME_IDS)) fail('theme-boot.js: LEGACY map differs from LEGACY_THEME_IDS in themes.ts');
  if (!boot.includes(`'${THEME_MIRROR_KEY}'`)) fail(`theme-boot.js: does not read the "${THEME_MIRROR_KEY}" mirror`);
  if (!boot.includes(`'${reading.READING_VARS_MIRROR_KEY}'`)) fail(`theme-boot.js: does not read the "${reading.READING_VARS_MIRROR_KEY}" mirror`);

  // ---- Rust validation
  const rust = read(root, 'src-tauri/src/settings.rs');
  const rustIds = rustStringList(rust, 'THEME_IDS');
  if (!rustIds) fail('settings.rs: THEME_IDS not found');
  else if (!sameSet(rustIds, ids)) fail(`settings.rs: THEME_IDS [${rustIds}] differ from the catalogue [${ids}]`);
  const rustLegacy = rustPairs(rust, 'LEGACY_THEME_IDS');
  if (!rustLegacy || JSON.stringify(rustLegacy) !== JSON.stringify(LEGACY_THEME_IDS)) fail('settings.rs: LEGACY_THEME_IDS differ from themes.ts');
  const vocabularies = [
    ['READING_FONTS', reading.READING_FONTS],
    ['READING_LEADINGS', reading.READING_LEADINGS],
    ['READING_MEASURES', reading.READING_MEASURES],
    ['READING_SPACINGS', reading.READING_SPACINGS],
  ];
  for (const [name, options] of vocabularies) {
    const list = rustStringList(rust, name);
    const tsIds = options.map((option) => option.id);
    if (!list) fail(`settings.rs: ${name} not found`);
    else if (!sameSet(list, tsIds)) fail(`settings.rs: ${name} [${list}] differ from reading-options.ts [${tsIds}]`);
  }
  const range = rustRange(rust, 'READING_SIZE_RANGE');
  const sizes = reading.READING_SIZES;
  if (!range) fail('settings.rs: READING_SIZE_RANGE not found');
  else if (Math.min(...sizes) < range[0] || Math.max(...sizes) > range[1]) fail(`settings.rs: READING_SIZE_RANGE ${range} does not cover the selectable sizes ${sizes}`);
  if (!/"theme"\s*=>\s*validate_theme/.test(rust) || !/"readingPrefs"\s*=>\s*validate_reading_prefs/.test(rust)) fail('settings.rs: validate_setting does not handle "theme" and "readingPrefs"');
  if (!/\|\s*"theme"\s*\|\s*"readingPrefs"/.test(rust.replace(/\s+/g, ' '))) fail('settings.rs: validate_setting_key does not list "theme" and "readingPrefs"');

  // ---- docs
  const docsPath = 'docs/THEMES.md';
  if (!existsSync(resolve(root, docsPath))) {
    fail(`${docsPath} is missing`);
  } else {
    const docs = read(root, docsPath);
    for (const theme of THEMES) {
      const row = docs.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${theme.id}\``));
      if (!row) fail(`${docsPath}: no table row for theme \`${theme.id}\``);
      else if (!row.includes(`| ${theme.label} |`)) fail(`${docsPath}: label for \`${theme.id}\` should be "${theme.label}"`);
    }
    for (const [legacy, target] of Object.entries(LEGACY_THEME_IDS)) {
      if (!docs.includes(`\`${legacy}\``) || !docs.includes(`\`${target}\``)) fail(`${docsPath}: legacy id \`${legacy}\` -> \`${target}\` is not documented`);
    }
  }

  // ---- bundled fonts
  const fontsCss = read(root, 'src/styles/fonts.css');
  const files = [...fontsCss.matchAll(/url\(['"]?\/fonts\/([^'")]+)['"]?\)/g)].map((match) => match[1]);
  if (!files.length) fail('fonts.css: no bundled font files are referenced');
  for (const file of files) {
    if (!file.endsWith('.woff2')) fail(`fonts.css: ${file} is not woff2`);
    if (!existsSync(resolve(root, 'static/fonts', file))) fail(`fonts.css: static/fonts/${file} does not exist`);
  }
  for (const licence of ['OFL-Literata.txt', 'OFL-Atkinson-Hyperlegible.txt']) {
    if (!existsSync(resolve(root, 'static/fonts', licence))) fail(`static/fonts/${licence} is missing (the OFL requires it to ship with the font)`);
  }
  if (/https?:\/\//.test(fontsCss.replace(/\/\*[\s\S]*?\*\//g, ''))) fail('fonts.css: must not reference remote URLs');

  return errors;
}

async function main() {
  const errors = await checkParity();
  if (errors.length) {
    for (const error of errors) console.error(`FAIL ${error}`);
    console.error(`Theme parity failed: ${errors.length} problem(s).`);
    process.exit(1);
  }
  const { THEMES } = await import(pathToFileURL(resolve(defaultRoot, 'src/lib/themes.ts')).href);
  console.log(`Theme parity passed: ${THEMES.length} themes agree across themes.css, themes.ts, theme-boot.js, settings.rs and docs/THEMES.md.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
