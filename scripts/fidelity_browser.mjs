#!/usr/bin/env node
// ./scripts/fidelity_browser.mjs
/**
 * Rendering fidelity gate: how callouts, math, diagrams and tables actually look, under the style
 * policy of the packaged app.
 *
 * Tauri adds a nonce to `style-src` in packaged builds, which cancels 'unsafe-inline'. The dev server
 * has no such policy, so a diagram drawn as black boxes on a phone looked perfect in every other gate.
 *
 *   node scripts/fidelity_browser.mjs
 *   FIDELITY_SHOTS=<dir>   also write PNGs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectRoot, withViteChromium } from './lib/browser.mjs';

const NONCE = 'fidelity-nonce';
// The app's own policy, plus the nonces the host adds and the dev server's live-reload socket.
const policy = JSON.parse(readFileSync(join(projectRoot, 'src-tauri', 'tauri.conf.json'), 'utf8')).app.security.csp
  .replace(/(style-src|script-src) /g, `$1 'nonce-${NONCE}' `)
  .replace('connect-src ', 'connect-src ws: ');
const failures = [];
let assertions = 0;
function check(name, condition, detail = '') {
  assertions += 1;
  if (!condition) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

// Without this source every IPC call falls back to a slow text channel on Windows and Android.
check('the policy allows the fast IPC channel', /connect-src [^;]*http:\/\/ipc\.localhost/.test(policy) && /connect-src [^;]*ipc:/.test(policy));

await withViteChromium(async ({ browser, origin }) => {
  const page = await browser.newPage({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2 });
  await page.route('**/fidelity.html', async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace('<head>', `<head><meta property="csp-nonce" nonce="${NONCE}">`)
      .replace(/<(script|style)(?=[\s>])/g, `<$1 nonce="${NONCE}"`);
    await route.fulfill({ response, body, headers: { ...response.headers(), 'content-security-policy': policy } });
  });
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  await page.goto(`${origin}/scripts/fixtures/fidelity.html`);
  await page.waitForFunction(() => document.querySelectorAll('.diagram-output svg').length === 2 && document.querySelector('.katex'), null, { timeout: 20_000 }).catch(async (error) => {
    const state = await page.evaluate(() => document.querySelector('#host')?.textContent?.slice(0, 400));
    throw new Error(`${error.message}\n${problems.slice(0, 6).join('\n')}\n${state}`);
  });
  await page.evaluate(() => document.fonts.ready);

  const look = await page.evaluate(() => {
    const css = (/** @type {string} */ selector, /** @type {string | undefined} */ pseudo = undefined) => getComputedStyle(/** @type {Element} */ (document.querySelector(selector)), pseudo);
    const box = (/** @type {Element} */ element) => element.getBoundingClientRect();
    const probe = document.createElement('div');
    probe.setAttribute('style', 'width: 7px');
    document.body.append(probe);
    const policyActive = probe.style.width !== '7px';
    probe.remove();
    const node = /** @type {Element} */ (document.querySelector('.diagram-output[data-diagram-language="mermaid"] .node'));
    const shape = /** @type {Element} */ (node.querySelector('rect, path, polygon'));
    const label = /** @type {Element} */ (node.querySelector('text'));
    const wide = /** @type {HTMLElement} */ (document.querySelector('#wide'));
    return {
      policyActive,
      alerts: ['note', 'tip', 'important', 'warning', 'caution'].map((kind) => ({
        kind,
        rule: css(`.markdown-alert-${kind}`).borderInlineStartWidth,
        title: css(`.markdown-alert-${kind} .markdown-alert-title`).color,
        icon: css(`.markdown-alert-${kind} .markdown-alert-title`, '::before').maskImage.slice(0, 9),
      })),
      text: css('.markdown-view').color,
      alignRight: css('#aligned td[align="right"]').textAlign,
      alignCenter: css('#aligned th[align="center"]').textAlign,
      wide: { overflows: wide.scrollWidth > wide.clientWidth, shades: getComputedStyle(wide).backgroundImage.split('linear-gradient').length - 1 },
      mathCopy: box(/** @type {Element} */ (document.querySelector('.katex-mathml'))).width,
      mathFont: css('.katex').fontFamily,
      mathFontLoaded: [...document.fonts].some((font) => font.family.includes('KaTeX') && font.status === 'loaded'),
      diagramFill: getComputedStyle(shape).fill,
      labelFill: getComputedStyle(label).fill,
      labelInside: box(label).left >= box(shape).left && box(label).right <= box(shape).right,
      graphvizWidth: box(/** @type {Element} */ (document.querySelector('.diagram-output[data-diagram-language="dot"] svg'))).width,
      graphvizFill: css('.diagram-output[data-diagram-language="dot"] .node ellipse').fill,
    };
  });
  check('the test page enforces the packaged style policy', look.policyActive);
  for (const alert of look.alerts) {
    check(`${alert.kind} callout has a coloured rule, title and icon`, alert.rule === '4px' && alert.title !== look.text && alert.icon === 'url("data', JSON.stringify(alert));
  }
  check('callout kinds have five colours', new Set(look.alerts.map((alert) => alert.title)).size === 5);
  check('columns keep their alignment', look.alignRight === 'right' && look.alignCenter === 'center', `${look.alignRight} ${look.alignCenter}`);
  check('a table wider than the phone shows shaded edges', look.wide.overflows && look.wide.shades === 4, JSON.stringify(look.wide));
  check('math shows once, in its own font', look.mathCopy <= 1.5 && look.mathFont.includes('KaTeX') && look.mathFontLoaded, `${look.mathCopy} ${look.mathFont} ${look.mathFontLoaded}`);
  check('diagram shapes use the theme, not black', look.diagramFill === 'rgb(32, 34, 37)', look.diagramFill);
  check('diagram labels are readable and fit', look.labelFill === 'rgb(232, 228, 220)' && look.labelInside, `${look.labelFill} ${look.labelInside}`);
  check('a small diagram is not blown up', look.graphvizWidth < 160, `${look.graphvizWidth}`);
  check('Graphviz shapes use the theme too', look.graphvizFill === 'rgb(32, 34, 37)', look.graphvizFill);
  if (process.env.FIDELITY_SHOTS) await page.screenshot({ path: join(process.env.FIDELITY_SHOTS, 'fidelity.png'), fullPage: true });

  await page.locator('.diagram-preview-trigger').first().click();
  const preview = page.locator('.media-preview-diagram .node').first().locator('rect, path, polygon').first();
  await preview.waitFor();
  const previewFill = await preview.evaluate((element) => getComputedStyle(element).fill);
  check('the enlarged diagram keeps its colours', previewFill === 'rgb(32, 34, 37)', previewFill);
  const fill = await page.locator('.media-preview-stage').evaluate((stage) => {
    const dialog = /** @type {Element} */ (stage.closest('.media-preview-dialog'));
    return stage.getBoundingClientRect().height / dialog.getBoundingClientRect().height;
  });
  check('the preview area fills its window', fill > 0.6, `${fill}`);
  if (process.env.FIDELITY_SHOTS) await page.screenshot({ path: join(process.env.FIDELITY_SHOTS, 'preview.png') });
});

if (failures.length) {
  console.error(`Rendering fidelity: ${failures.length} of ${assertions} checks failed`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`Rendering fidelity: ${assertions} checks passed under the packaged content policy.`);
