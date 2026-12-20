#!/usr/bin/env node
/** Real-browser proof that inert HTML cannot request disabled remote media. */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';
await withViteChromium(async ({ browser, origin }) => {
  const page = await browser.newPage();
  const requests = [];
  await page.route('https://www.youtube-nocookie.com/**', async (route) => { requests.push(route.request().url()); await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Test provider</title>' }); });
  await page.goto(`${origin}/scripts/fixtures/media-privacy.html`);
  await page.waitForFunction(() => typeof window.mountMediaFixture === 'function');
  await page.evaluate(() => window.mountMediaFixture(false));
  await page.waitForFunction(() => document.querySelector('iframe[data-media-error]'));
  assert.deepEqual(requests, [], 'disabled embeds must make zero requests, including during initial HTML mounting');
  await page.evaluate(() => window.mountMediaFixture(true, true));
  await page.waitForFunction(() => document.querySelector('iframe[data-media-src]'));
  assert.deepEqual(requests, [], 'enabled embeds stay inert outside the lazy viewport');
  await page.locator('iframe').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('iframe')?.getAttribute('src')?.startsWith('https://'));
  await page.locator('.media-preview-trigger').waitFor();
  assert.equal(requests.length, 1, 'an allowed visible embed loads once');
  await page.evaluate(() => window.mountMediaFixture(false));
  await page.waitForFunction(() => document.querySelector('iframe[data-media-error]'));
  assert.equal(requests.length, 1, 'disabling again must unload and stop new provider requests');
  console.log('Remote media privacy: 4 browser assertions passed');
});
