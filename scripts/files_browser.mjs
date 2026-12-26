#!/usr/bin/env node
/**
 * File management, templates and export in the real shell, with simulated IPC.
 * Native behaviour is covered by the Rust tests of store_files.rs, textpack.rs
 * and bundle_export.rs. `--shots <dir>` also writes screenshots.
 */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined;

await withViteChromium(async ({ browser, origin }) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  /** @param {string} name */
  const shot = async (name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
  const calls = () => page.evaluate(() => window.reviewFixture.fileCalls);
  /** @param {string} name */
  const row = (name) => page.locator(`[role="treeitem"][data-node-name="${name}"]`);

  await page.goto(`${origin}/scripts/fixtures/app-review.html?workspace`);
  await page.locator('.home').waitFor();
  await shot('welcome');
  if (!await row('README.md').isVisible()) await page.getByRole('button', { name: /left sidebar/i }).first().click();
  await row('README.md').click();
  await page.locator('.markdown-view p').first().waitFor();

  // A new document from a template, in a folder that does not exist yet.
  await page.getByRole('button', { name: 'New document', exact: true }).first().click();
  const create = page.getByRole('dialog', { name: 'New document' });
  await create.getByRole('radio', { name: /Meeting notes/ }).check({ force: true });
  await create.getByLabel('Folder').fill('meetings/2026');
  await create.getByText('This folder will be created.').waitFor();
  await shot('new-document');
  await create.getByRole('button', { name: 'Create' }).click();
  await row('2026').waitFor();
  const created = (await calls()).at(-1);
  assert.equal(created.command, 'create_workspace_file');
  assert.equal(created.args.folder, 'meetings/2026');
  assert.match(String(created.args.source), /^# Meeting/);

  // Keyboard: the menu key opens the row menu, F2 renames, an open document follows.
  await row('setup.md').click();
  await row('setup.md').focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Actions for setup.md' });
  await menu.waitFor();
  await shot('file-menu');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await row('setup.md').evaluate((node) => node === document.activeElement), true, 'focus returns to the row');
  await page.keyboard.press('F2');
  const rename = page.getByRole('dialog', { name: 'Rename setup.md' });
  await rename.getByLabel('New name').fill('install');
  await shot('rename');
  await page.keyboard.press('Enter');
  await row('install.md').waitFor();
  await page.waitForFunction(() => window.reviewFixture.windowTitle.includes('install.md'));

  // Trash asks first, and Cancel is the default.
  await row('README.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to trash…' }).click();
  const trash = page.getByRole('alertdialog', { name: 'Move README.md to the trash?' });
  await trash.waitFor();
  assert.equal(await trash.getByRole('button', { name: 'Cancel' }).evaluate((node) => node === document.activeElement), true);
  await trash.getByRole('button', { name: 'Move to trash' }).click();
  await row('README.md').waitFor({ state: 'detached' });

  // Export: the bundle report names what is missing; HTML stands alone.
  await page.keyboard.press('Control+Shift+E');
  const dialog = page.getByRole('dialog', { name: 'Export for offline use' });
  await dialog.waitFor();
  await shot('export');
  await dialog.getByRole('button', { name: 'Export' }).click();
  await page.getByText('missing.png (file not found)').waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.keyboard.press('Control+Shift+E');
  await dialog.getByRole('radio', { name: /Web page/ }).check({ force: true });
  await dialog.getByRole('button', { name: 'Export' }).click();
  await page.waitForFunction(() => window.reviewFixture.exported || document.querySelector('.dialog-error'), null, { timeout: 8000 });
  assert.equal(await page.locator('.dialog-error').allTextContents().then((all) => all.join()), '');
  assert.match(await page.evaluate(() => window.reviewFixture.exported), /From the workspace\./);
  assert.match(await page.evaluate(() => window.reviewFixture.exported), /default-src 'none'/);

  // Cloud folders found on this computer.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('cloud');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Open a folder from Google Drive' }).waitFor();
  await shot('cloud');
  assert.deepEqual(errors, []);
  console.log('Files: templates, folders, rename, trash, export and cloud folders passed (simulated IPC)');
});
