import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkAllThemes,
  composite,
  contrastRatio,
  evaluateTheme,
  extractThemes,
  parseColor,
  parseRules,
  resolveToken,
} from './check-theme-contrast.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const themesCss = readFileSync(resolve(root, 'src/styles/themes.css'), 'utf8');

describe('colour maths', () => {
  it('matches the WCAG reference ratios', () => {
    assert.equal(contrastRatio(parseColor('#000'), parseColor('#fff')).toFixed(2), '21.00');
    assert.equal(contrastRatio(parseColor('#fff'), parseColor('#fff')).toFixed(2), '1.00');
    // #767676 on white is the classic 4.54:1 AA threshold grey.
    assert.equal(contrastRatio(parseColor('#767676'), parseColor('#ffffff')).toFixed(2), '4.54');
    assert.ok(contrastRatio(parseColor('#777777'), parseColor('#ffffff')) < 4.5);
  });

  it('parses short, long and alpha hex and rejects everything else', () => {
    assert.deepEqual(parseColor('#fa0'), { r: 255, g: 170, b: 0, a: 1 });
    assert.equal(parseColor('#00000080').a.toFixed(2), '0.50');
    assert.throws(() => parseColor('rgb(0,0,0)'));
    assert.throws(() => parseColor('Highlight'));
  });

  it('composites a translucent colour over an opaque one', () => {
    assert.deepEqual(composite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 }), { r: 128, g: 128, b: 128, a: 1 });
  });
});

describe('parsing', () => {
  const css = `
    /* comment { not a rule } */
    @layer tokens {
      :root, :root[data-theme='ink'], [data-theme-preview='ink'] { color-scheme: dark; --text: #fff; --alias: var(--text); }
      @media (prefers-color-scheme: light) {
        :root[data-theme='system'] { --text: #000; }
      }
      :root:root { --focus: Highlight; }
    }`;

  it('collects rules inside layers and media queries', () => {
    const rules = parseRules(css);
    assert.equal(rules.length, 3);
    assert.equal(rules[0].declarations.get('--text'), '#fff');
  });

  it('attributes a block to every theme id its selector names, ignoring system-colour overrides', () => {
    const themes = extractThemes(css);
    assert.deepEqual([...themes.keys()].sort(), ['ink', 'system']);
    assert.equal(themes.get('system').get('--text'), '#000');
    assert.equal(themes.get('ink').get('color-scheme'), 'dark');
  });

  it('resolves var() aliases and reports loops and gaps', () => {
    const tokens = extractThemes(css).get('ink');
    assert.equal(resolveToken(tokens, '--alias'), '#fff');
    assert.throws(() => resolveToken(tokens, '--missing'), /not defined/);
    assert.throws(() => resolveToken(new Map([['--a', 'var(--b)'], ['--b', 'var(--a)']]), '--a'), /loop/);
  });
});

describe('the shipped catalogue', () => {
  it('passes every WCAG pair in every theme', async () => {
    const { results, missing } = await checkAllThemes();
    assert.deepEqual(missing, []);
    const failures = results.filter((result) => !result.ok).map((result) => `${result.theme}: ${result.label} ${result.ratio.toFixed(2)}`);
    assert.deepEqual(failures, []);
    const themeIds = new Set(results.map((result) => result.theme));
    assert.deepEqual([...themeIds].sort(), ['black', 'contrast-dark', 'contrast-light', 'ink', 'mist', 'paper', 'sepia', 'slate']);
    assert.ok(results.length > 400);
  });

  it('holds the high-contrast themes to AAA for text', async () => {
    const { results } = await checkAllThemes();
    const body = results.find((result) => result.theme === 'contrast-light' && result.fg === '--text' && result.bg === '--panel');
    assert.equal(body.min, 7);
    const paper = results.find((result) => result.theme === 'paper' && result.fg === '--text' && result.bg === '--panel');
    assert.equal(paper.min, 4.5);
  });

  it('flags a theme whose muted text drops below 4.5:1', () => {
    const tokens = new Map(extractThemes(themesCss).get('paper'));
    tokens.set('--muted', '#a09a8c');
    const failures = evaluateTheme('paper', tokens).filter((result) => !result.ok);
    assert.ok(failures.some((failure) => failure.fg === '--muted' && failure.bg === '--panel'));
  });

  it('flags a missing or non-literal token instead of skipping it', () => {
    const tokens = new Map(extractThemes(themesCss).get('ink'));
    tokens.delete('--focus');
    tokens.set('--link', 'rgb(1, 2, 3)');
    const failures = evaluateTheme('ink', tokens).filter((result) => !result.ok);
    assert.ok(failures.some((failure) => failure.error?.includes('--focus')));
    assert.ok(failures.some((failure) => failure.error?.includes('literal')));
  });

  it('measures accent-strong on the accent wash rather than on the bare surface', () => {
    const tokens = new Map(extractThemes(themesCss).get('paper'));
    const wash = evaluateTheme('paper', tokens).find((result) => result.label.includes('accent wash over app-bg'));
    assert.ok(wash);
    const bare = contrastRatio(parseColor(tokens.get('--accent-strong')), parseColor(tokens.get('--app-bg')));
    assert.ok(wash.ratio < bare, 'the wash darkens the surface, so the ratio is lower than on the bare surface');
  });
});
