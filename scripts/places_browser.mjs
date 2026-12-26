#!/usr/bin/env node
/**
 * Backup and sync in the real shell with simulated IPC: from the library to Settings, connecting to a
 * server, choosing a folder, saving, the result, a decision and removing. The copying itself is covered
 * by the Rust tests in src-tauri/src/places. `--shots <dir>` also writes screenshots.
 */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined;
const FINGERPRINT = 'SHA256:9xYbq2mQpP0s5s1c6b3vHkZ0m2oT8uWd4eRfGtYhUjI';
const KEYBOARD = { compact: 300, short: 200 };

/** Runs in the page: a server with an own identity, one folder and one place at most. */
function simulatePlaces({ fingerprint, phone }) {
  let internals;
  const calls = [];
  Object.assign(window, { placesCalls: calls });
  const place = {
    id: 'one', name: 'Home server', kind: 'sftp', address: 'nas.local', user: 'sam', protection: 'encrypted', allowInsecure: false, hasSecret: true,
    folder: '/Documents', mode: 'sync', source: '', auto: true, wifiOnly: true, running: null,
    result: { outcome: { type: 'decision', question: 'manyDeletions', here: 0, there: 42, total: 60 }, finishedAt: Date.now() - 120_000, succeededAt: Date.now() - 86_400_000, sent: 3, fetched: 1, deletedHere: 0, deletedThere: 0, conflicts: ['Notes/Trip.md'], skipped: [{ path: 'big.slate', reason: 'It is too large.' }], skippedTotal: 1, total: 60 },
  };
  let saved = false;
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set(value) {
      const original = value.invoke;
      value.invoke = async (command, args = {}) => {
        if (!command.startsWith('places_')) return original(command, args);
        calls.push([command, args]);
        if (command === 'places_list') return { hasFolders: !phone, hasWifiChoice: phone, inBackground: phone, hasGoogle: true, hasIcloud: false, places: saved ? [place] : [] };
        if (command === 'places_connect' && args.draft.kind === 'smb') {
          return args.draft.allowInsecure ? { state: 'ready', session: 's', folder: '/', address: 'nas.local' } : { state: 'unprotected' };
        }
        if (command === 'places_google') return new Promise((_, reject) => { /** @type {any} */ (window).stopGoogle = () => reject(new Error('It was stopped.')); });
        if (command === 'places_google_cancel') /** @type {any} */ (window).stopGoogle();
        if (command === 'places_connect') return { state: 'trust', session: 's', server: { kind: 'sshHostKey', fingerprint, previous: null } };
        if (command === 'places_trust') return { state: 'ready', session: 's', folder: '/', address: 'nas.local' };
        if (command === 'places_browse') return { folder: args.folder || '/', parent: args.folder === '/' ? null : '/', names: args.folder === '/' ? ['Documents', 'Photos'] : [], more: false, hasFiles: false };
        if (command === 'places_pick_folder') return { token: 't', label: 'Documents' };
        if (command === 'places_save') { saved = true; return 'one'; }
        if (command === 'places_remove') { saved = false; }
        return undefined;
      };
      internals = value;
    },
  });
}

/** Runs in the page: what sticks out of the space above the keyboard, or is too small for a finger. */
function measure({ touch, keyboard }) {
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  const box = dialog.getBoundingClientRect();
  const focused = document.activeElement?.getBoundingClientRect();
  return {
    fits: box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight - keyboard + 1 && dialog.scrollWidth <= dialog.clientWidth + 1,
    small: touch ? [...dialog.querySelectorAll('button, select, summary, input:not([type="checkbox"], [type="radio"])')].filter((item) => item.getClientRects().length && item.getBoundingClientRect().height < 43.5).map((item) => item.getAttribute('aria-label') || item.textContent || item.tagName) : [],
    focusShown: !focused || !keyboard || (focused.top >= box.top - 1 && focused.bottom <= box.bottom + 1),
  };
}

await withViteChromium(async ({ browser, origin }) => {
  const screens = [
    { name: 'desktop', width: 1200, height: 800, theme: 'light', layout: 'regular' },
    { name: 'phone', width: 360, height: 740, theme: 'light', layout: 'compact' },
    { name: 'landscape', width: 915, height: 412, theme: 'dark', layout: 'short' },
  ];
  for (const { name, width, height, theme, layout } of screens) {
    const phone = layout !== 'regular';
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme === 'dark' ? 'dark' : 'light', hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(simulatePlaces, { fingerprint: FINGERPRINT, phone });
    await page.goto(`${origin}/scripts/fixtures/${phone ? 'mobile-document-fixture.html?library=1' : 'app-review.html?workspace&many=5'}`);
    let keyboard = 0;
    /** @param {string} part */
    const check = async (part) => {
      await page.waitForTimeout(250);
      if (shots) await page.screenshot({ path: `${shots}/places-${name}-${part}.png` });
      const found = await page.evaluate(measure, { touch: phone, keyboard });
      assert.ok(found.fits, `${name} ${part}: the dialog fits`);
      assert.deepEqual(found.small, [], `${name} ${part}: touch targets`);
      assert.ok(found.focusShown, `${name} ${part}: the field being filled in is visible`);
    };
    /** The on-screen keyboard as layout-policy reports it. @param {boolean} up */
    const setKeyboard = async (up) => {
      keyboard = up && phone ? KEYBOARD[/** @type {'compact' | 'short'} */ (layout)] : 0;
      await page.evaluate((inset) => {
        const root = document.documentElement;
        if (inset) { root.dataset.keyboard = 'open'; root.style.setProperty('--keyboard-inset', `${inset}px`); }
        else { delete root.dataset.keyboard; root.style.removeProperty('--keyboard-inset'); }
      }, keyboard);
    };

    await (phone ? page.getByRole('button', { name: 'Open menu' }) : page.locator('.file-tree [role="treeitem"]').first()).waitFor();
    if (phone) {
      await page.getByRole('button', { name: 'Open menu' }).tap();
      await page.getByRole('button', { name: /My documents/ }).first().tap();
      await page.locator('dialog.library-screen .lib-head').waitFor();
      const places = page.getByRole('button', { name: 'Folders, groups and tags' });
      if (await places.isVisible()) await places.tap();
    } else await page.getByRole('button', { name: 'Open the library' }).click();
    await page.getByRole('button', { name: 'Backup and sync…' }).click();
    const settings = page.locator('dialog.settings-modal');
    await settings.waitFor();
    await page.waitForTimeout(300);
    const [title, bar] = await Promise.all([settings.locator('#places-heading').boundingBox(), settings.locator('.settings-header').boundingBox()]);
    assert.ok(title && bar && title.y >= bar.y + bar.height, `${name}: the heading is not under the bar`);
    await settings.getByRole('button', { name: 'Set up a backup…' }).click();

    const dialog = page.locator('#place-dialog');
    await check('kind');
    await dialog.getByRole('radio', { name: /SFTP/ }).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await setKeyboard(true);
    for (const [label, value] of [['Address', 'nas.local'], ['User name', 'sam'], ['Password', 'only-a-test']]) {
      const field = dialog.locator('label').filter({ hasText: label }).locator('input:not([type="radio"])');
      await field.fill(value);
      // Filling focuses without scrolling, unlike a finger or Tab.
      await field.blur();
      await field.focus();
      await check(`field-${label.split(' ')[0]?.toLowerCase()}`);
    }
    await setKeyboard(false);
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    await dialog.getByText('Is this your server?').waitFor();
    await dialog.getByText(FINGERPRINT).waitFor();
    await check('identity');
    await dialog.getByRole('button', { name: 'Yes, this is my server' }).click();
    await dialog.getByRole('button', { name: 'Documents', exact: true }).click();
    await check('folder');
    await dialog.getByRole('button', { name: 'Use this folder' }).click();
    if (!phone) await dialog.getByRole('button', { name: /Choose a.* folder…/ }).click();
    await check('options');
    await dialog.getByRole('button', { name: 'Save and start' }).click();
    await dialog.waitFor({ state: 'detached' });

    const place = settings.getByRole('listitem', { name: 'Home server' });
    await place.waitFor();
    await place.scrollIntoViewIfNeeded();
    await check('place');
    await place.getByRole('group', { name: 'Your answer is needed' }).getByRole('button').first().click();
    const calls = await page.evaluate(() => window.placesCalls);
    assert.deepEqual(calls.filter(([command]) => command === 'places_trust').map(([, args]) => args.fingerprint), [FINGERPRINT]);
    assert.equal(calls.find(([command]) => command === 'places_save')?.[1].choices.folder, '/Documents');
    assert.equal(calls.findLast(([command]) => command === 'places_run')?.[1].answer, 'bringBack');
    await place.getByRole('button', { name: 'Remove Home server' }).click();
    await check('remove');
    await page.locator('#place-confirm').getByRole('button', { name: 'Remove', exact: true }).click();
    await settings.getByRole('button', { name: 'Set up a backup…' }).click();

    // A Samba server without encryption: consent first, and a share must be chosen.
    await dialog.getByRole('radio', { name: /Samba/ }).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.locator('label').filter({ hasText: 'Address' }).locator('input').fill('nas.local');
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    await dialog.getByRole('checkbox', { name: /I understand/ }).check();
    await check('unprotected');
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    await dialog.getByText('These are the shares of your server').waitFor();
    assert.ok(await dialog.getByRole('button', { name: 'Use this folder' }).isDisabled(), `${name}: a share must be opened`);
    await check('shares');
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.getByRole('radio', { name: /Google account/ }).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await check('google');
    if (!phone) {
      await dialog.getByRole('button', { name: 'Sign in with Google' }).click();
      await dialog.getByText(/in your browser/).waitFor();
      await dialog.getByRole('button', { name: 'Stop waiting' }).click();
      await dialog.getByRole('alert').waitFor();
    }
    assert.deepEqual(errors, [], name);
    await context.close();
    console.log(`ok ${name}`);
  }
  console.log('Backup and sync: every check passed (simulated IPC).');
});
