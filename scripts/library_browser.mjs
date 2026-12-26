#!/usr/bin/env node
/**
 * The library screen in the real shell with thousands of simulated documents:
 * search, sorting, groups, selecting many, moving, deleting, keyboard, drag,
 * and the phone layouts. Native behaviour is covered by store_library.rs.
 * `--shots <dir>` also writes screenshots.
 */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined;
const COUNT = 3000;

await withViteChromium(async ({ browser, origin }) => {
  const open = async ([width, height], phone) => {
    const context = await browser.newContext({ viewport: { width, height }, ...(phone ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/scripts/fixtures/app-review.html?workspace&many=${COUNT}`);
    const screen = page.locator('dialog.library-screen');
    return {
      page, context, errors, screen,
      shot: async (name) => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: `${shots}/${width}x${height}-${name}.png` }); } },
      calls: () => page.evaluate(() => /** @type {any} */ (window).reviewFixture.fileCalls),
      total: () => screen.locator('.lib-total').innerText(),
    };
  };

  await Promise.all([
    (async () => {
      const { page, context, errors, screen, shot, calls, total } = await open([1440, 900], false);
      await page.locator('.file-tree [role="treeitem"]').first().waitFor();
      // A large folder starts closed instead of drawing thousands of rows.
      assert.ok(await page.locator('.file-tree [role="treeitem"]').count() < 30, 'large folders start closed');
      await page.getByRole('button', { name: 'Open the library' }).click();
      await screen.locator('.lib-row').first().waitFor();
      assert.equal(await total(), '3,003 documents');
      assert.ok(await screen.locator('.lib-row').count() < 120, 'only the rows near the screen are drawn');
      await shot('all');

      const box = screen.getByRole('searchbox', { name: 'Search documents' });
      const started = Date.now();
      await box.fill('note 12');
      await page.waitForFunction(() => document.querySelector('.lib-total')?.textContent?.startsWith('1'));
      assert.ok(Date.now() - started < 1500, 'searching answers at once');
      await box.fill('timber');
      await page.waitForFunction(() => document.querySelector('.lib-total')?.textContent !== '0 documents' && !document.querySelector('.lib-total')?.textContent?.startsWith('1'));
      await shot('search');
      await box.press('Escape');
      assert.equal(await total(), '3,003 documents', 'Escape clears the search, not the library');

      await screen.getByLabel('Sort by').selectOption('name:asc');
      assert.equal(await screen.locator('.lib-date').count(), 0, 'date headings only belong to date order');
      await screen.getByLabel('Sort by').selectOption('modified:desc');

      // A range with Shift, more with Ctrl, then into a new group.
      const rows = screen.locator('.lib-row .lib-open');
      await rows.nth(1).click({ modifiers: ['Control'] });
      await rows.nth(5).click({ modifiers: ['Shift'] });
      await screen.getByText('5 selected').waitFor();
      await shot('selected');
      await screen.getByRole('button', { name: 'Group', exact: true }).click();
      await page.getByRole('button', { name: 'New group…' }).click();
      await page.locator('#library-name').getByLabel('Name').fill('Reading list');
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await screen.getByRole('heading', { name: 'Reading list' }).waitFor();
      assert.equal(await total(), '5 documents');
      await shot('group');

      // Ctrl+A and Move take everything that is shown.
      await rows.first().focus();
      await page.keyboard.press('Control+a');
      await screen.getByRole('button', { name: 'Move', exact: true }).click();
      await shot('move');
      await page.locator('#library-pick').getByRole('button', { name: 'Recipes' }).click();
      await page.locator('#library-pick').waitFor({ state: 'detached' });
      const move = (await calls()).find((call) => call.command === 'move_workspace_entries');
      assert.equal(move.args.relativePaths.length, 5);
      assert.equal(move.args.newFolder, 'Recipes');

      // Dragging a row onto a folder moves it.
      await screen.locator('.lib-place', { hasText: 'All documents' }).click();
      const from = await rows.nth(2).boundingBox();
      const to = await screen.locator('[data-drop="folder:Travel"]').boundingBox();
      await page.mouse.move(from.x + 60, from.y + 20);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + 60, { steps: 4 });
      await page.mouse.move(to.x + 60, to.y + 12, { steps: 6 });
      await screen.locator('.lib-place.dropping').waitFor();
      await shot('drag');
      await page.mouse.up();
      await page.waitForFunction(() => /** @type {any} */ (window).reviewFixture.fileCalls.filter((call) => call.command === 'move_workspace_entries').length === 2);
      assert.equal((await calls()).filter((call) => call.command === 'move_workspace_entries').at(-1).args.newFolder, 'Travel');
      assert.equal(await screen.count(), 1, 'dropping does not open the document');

      // Deleting asks first.
      await rows.nth(1).click({ modifiers: ['Control'] });
      await page.keyboard.press('Delete');
      await page.getByRole('alertdialog', { name: 'Delete 1 document?' }).getByRole('button', { name: 'Delete' }).click();
      await page.waitForFunction(() => document.querySelector('.lib-total')?.textContent === '3,002 documents');

      await rows.nth(1).click();
      await screen.waitFor({ state: 'detached' });
      await page.locator('.markdown-view', { hasText: 'From the workspace' }).waitFor();
      await page.keyboard.press('Control+Shift+l');
      await screen.locator('.lib-row').first().waitFor();
      await page.keyboard.press('Escape');
      await screen.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await context.close();
    })(),
    .../** @type {[number, number][]} */ ([[393, 852], [850, 383]]).map(async (size) => {
      const { page, context, errors, screen, shot, total } = await open(size, true);
      const portrait = size[1] > size[0];
      await page.waitForFunction(() => /** @type {any} */ (window).reviewFixture.calls.includes('reopen_last_workspace'));
      await page.keyboard.press('Control+Shift+l');
      await screen.locator('.lib-row').first().waitFor();
      await shot('all');
      await screen.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
      const frame = await screen.boundingBox();
      assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [0, 0, ...size], 'the library fills a phone screen');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no sideways scroll');
      const small = await screen.locator('button:visible, select:visible').evaluateAll((nodes) => nodes.map((node) => { const box = node.getBoundingClientRect(); return { width: box.width, height: box.height, label: node.getAttribute('aria-label') ?? node.textContent?.trim(), right: box.right }; }).filter((box) => box.right > 0 && (box.width < 43.5 || box.height < 43.5)));
      assert.deepEqual(small, [], 'every control is large enough to touch');
      if (portrait) {
        await screen.getByRole('button', { name: 'Folders, groups and tags' }).tap();
        await shot('places');
      }
      await screen.locator('.lib-place', { hasText: 'Travel' }).first().tap();
      await page.waitForFunction(() => document.querySelector('.lib-place-title')?.textContent === 'Travel');
      assert.match(await total(), /^7\d\d documents$/);
      await page.waitForTimeout(300);
      // Press and hold selects, then a tap adds.
      const row = screen.locator('.lib-row .lib-open');
      await row.nth(1).dispatchEvent('pointerdown', { pointerType: 'touch', button: 0 });
      await page.waitForTimeout(500);
      await row.nth(1).dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true });
      await row.nth(1).dispatchEvent('click');
      await screen.getByText('1 selected').waitFor();
      await row.nth(2).tap();
      await screen.getByText('2 selected').waitFor();
      // Only icons fit on a phone; a screen reader still needs their names.
      for (const name of ['Move', 'Group', 'Delete']) {
        await screen.getByRole('button', { name, exact: true }).waitFor({ timeout: 5_000 });
      }
      await shot('selected');
      await screen.getByRole('button', { name: 'Clear selection' }).tap();
      await row.nth(0).tap();
      await screen.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await context.close();
    }),
  ]);
});
console.log(JSON.stringify({ component: 'library', documents: COUNT, status: 'pass' }));
