import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkParity, rustPairs, rustRange, rustStringList } from './check-theme-parity.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  'src/lib/themes.ts',
  'src/lib/reading-options.ts',
  'src/styles/themes.css',
  'src/styles/fonts.css',
  'static/theme-boot.js',
  'src-tauri/src/settings.rs',
  'docs/THEMES.md',
];

/** Copy the files the check reads into a scratch root, let `mutate` break one, and return the problems. */
async function problemsAfter(mutate) {
  const scratch = mkdtempSync(join(tmpdir(), 'theme-parity-'));
  try {
    for (const file of FILES) {
      mkdirSync(dirname(join(scratch, file)), { recursive: true });
      cpSync(join(root, file), join(scratch, file));
    }
    mkdirSync(join(scratch, 'static/fonts'), { recursive: true });
    for (const file of readdirSync(join(root, 'static/fonts'))) cpSync(join(root, 'static/fonts', file), join(scratch, 'static/fonts', file));
    const edit = (file, change) => {
      const path = join(scratch, file);
      const before = readFileSync(path, 'utf8');
      const after = change(before);
      assert.notEqual(after, before, `mutation for ${file} changed nothing`);
      writeFileSync(path, after);
    };
    mutate(edit, scratch);
    return await checkParity(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe('the shipped repository', () => {
  it('has no parity problems', async () => {
    assert.deepEqual(await checkParity(root), []);
  });
});

describe('detects drift', () => {
  it('a catalogue theme without a CSS block', async () => {
    const errors = await problemsAfter((edit) => edit('src/styles/themes.css', (css) => css.replace(":root[data-theme='sepia'], [data-theme-preview='sepia']", ":root[data-theme='sepia-x'], [data-theme-preview='sepia-x']")));
    assert.ok(errors.some((error) => error.includes('no block for theme "sepia"')));
    assert.ok(errors.some((error) => error.includes('"sepia-x" is not in the catalogue')));
  });

  it('a theme that lacks a token, or uses a non-literal colour', async () => {
    const missing = await problemsAfter((edit) => edit('src/styles/themes.css', (css) => css.replace('--focus: #a6c4f4;', '')));
    assert.ok(missing.some((error) => error.includes('"slate" is missing --focus')));
    const literal = await problemsAfter((edit) => edit('src/styles/themes.css', (css) => css.replace('--link: #8db7f0;', '--link: rgb(1, 2, 3);')));
    assert.ok(literal.some((error) => error.includes('must be a literal #hex')));
  });

  it('system drifting away from paper', async () => {
    const errors = await problemsAfter((edit) => edit('src/styles/themes.css', (css) => css.replace(/(data-theme='system'\] \{[\s\S]*?--text: )#2b2b29/, '$1#2b2b2a')));
    assert.ok(errors.some((error) => error.includes('system --text')));
  });

  it('an id the native validator does not know', async () => {
    const errors = await problemsAfter((edit) => edit('src-tauri/src/settings.rs', (rust) => rust.replace('    "slate",\n', '')));
    assert.ok(errors.some((error) => error.includes('settings.rs: THEME_IDS')));
  });

  it('a reading vocabulary that differs from Rust', async () => {
    const errors = await problemsAfter((edit) => edit('src-tauri/src/settings.rs', (rust) => rust.replace('"literata", ', '')));
    assert.ok(errors.some((error) => error.includes('READING_FONTS')));
  });

  it('a pre-paint script with a stale id list', async () => {
    const errors = await problemsAfter((edit) => edit('static/theme-boot.js', (boot) => boot.replace("'mist', ", '')));
    assert.ok(errors.some((error) => error.includes('theme-boot.js: THEME_IDS')));
  });

  it('a documented label that was renamed', async () => {
    const errors = await problemsAfter((edit) => edit('docs/THEMES.md', (docs) => docs.replace('| `mist` | Mist |', '| `mist` | Fog |')));
    assert.ok(errors.some((error) => error.includes('label for `mist`')));
  });

  it('a missing font file or licence', async () => {
    const errors = await problemsAfter((_edit, scratch) => {
      rmSync(join(scratch, 'static/fonts/literata-latin-wght-normal.woff2'));
      rmSync(join(scratch, 'static/fonts/OFL-Literata.txt'));
    });
    assert.ok(errors.some((error) => error.includes('literata-latin-wght-normal.woff2 does not exist')));
    assert.ok(errors.some((error) => error.includes('OFL-Literata.txt is missing')));
  });
});

describe('Rust source readers', () => {
  const source = `
    const A: &[&str] = &["x", "y"];
    const B: &[(&str, &str)] = &[("light", "paper"), ("dark", "ink")];
    const R: std::ops::RangeInclusive<i64> = 70..=200;`;
  it('reads string lists, pairs and ranges', () => {
    assert.deepEqual(rustStringList(source, 'A'), ['x', 'y']);
    assert.deepEqual(rustPairs(source, 'B'), { light: 'paper', dark: 'ink' });
    assert.deepEqual(rustRange(source, 'R'), [70, 200]);
    assert.equal(rustStringList(source, 'MISSING'), null);
  });
});
