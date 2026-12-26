#!/usr/bin/env node
/** Browser UI contract tests using explicitly simulated native IPC. */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';
await withViteChromium(async ({ browser, origin }) => {
  let page;
  try {
    page = await browser.newPage();
    // Automatic saving is off here: these checks are about edits that are not on disk yet.
    await page.addInitScript(() => localStorage.setItem('markdown-native-autosave', 'false'));
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const url = `${origin}/scripts/fixtures/app-review.html`;
    async function openEditing() {
      await page.goto(url); await page.locator('.markdown-view p').first().waitFor();
      await page.getByRole('tab', { name: 'Write' }).click();
      await page.locator('.cm-live .cm-line').first().waitFor();
    }
    async function edit(text) {
      await page.locator('.cm-live .cm-line', { hasText: 'Editable review paragraph' }).click();
      await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await page.keyboard.type(text);
    }
    await openEditing(); await edit('Unsaved protected paragraph.');
    await page.evaluate(() => window.reviewFixture.emit('shutdown-request'));
    await page.getByRole('alertdialog', { name: 'Protect unsaved edits before quitting' }).waitFor();
    assert.equal(await page.locator('.app-shell').evaluate((shell) => shell.inert), true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await page.evaluate(() => window.reviewFixture.exited), false);
    await page.evaluate(() => { window.reviewFixture.failRecovery = true; window.reviewFixture.emit('shutdown-request'); });
    await page.getByRole('button', { name: 'Keep recovery and quit' }).click();
    await page.getByRole('alert').filter({ hasText: 'Simulated full disk' }).waitFor();
    assert.equal(await page.evaluate(() => window.reviewFixture.exited), false, 'failed recovery must keep the app open');
    await page.evaluate(() => { window.reviewFixture.failRecovery = false; });
    await page.getByRole('button', { name: 'Keep recovery and quit' }).click();
    await page.waitForFunction(() => window.reviewFixture.exited);
    assert.match(await page.evaluate(() => window.reviewFixture.recovery), /Unsaved protected paragraph/);
    await openEditing(); await edit('Save before quitting.');
    await page.evaluate(() => { window.reviewFixture.delaySave = 400; window.reviewFixture.emit('shutdown-request'); });
    await page.getByRole('button', { name: 'Save all and quit' }).click();
    await page.waitForFunction(() => window.reviewFixture.exited);
    assert.match(await page.evaluate(() => window.reviewFixture.saved), /Save before quitting/);
    await openEditing();
    await page.evaluate(() => { window.reviewFixture.failRender = true; });
    await edit('Retryable render paragraph.');
    await page.getByRole('tab', { name: 'Read' }).click();
    await page.getByRole('button', { name: 'Retry preview' }).waitFor();
    await page.evaluate(() => { window.reviewFixture.failRender = false; });
    await page.getByRole('button', { name: 'Retry preview' }).click();
    await page.locator('.markdown-view p').filter({ hasText: 'Retryable render paragraph' }).waitFor();
    // Reader-first: a document opens in the rendered reader, the window title names it, and Ctrl+E toggles editing.
    await page.goto(url); await page.locator('.markdown-view p').first().waitFor();
    assert.equal(await page.locator('.cm-live').count(), 0, 'documents must open in the reading view');
    await page.waitForFunction(() => window.reviewFixture.windowTitle === 'Review fixture \u2014 Deltos Slate');
    await page.keyboard.press('Control+e');
    await page.locator('.cm-live .cm-line').first().waitFor();
    await page.keyboard.press('Control+e');
    await page.waitForFunction(() => !document.querySelector('.cm-live'));
    // Drag to open: native code sends counts only; the overlay appears for the drag and the drop opens the grant.
    await page.evaluate(() => window.reviewFixture.emit('drag-state', { active: true, documents: 1, folders: 0, images: 0, unsupported: 0 }));
    const overlay = page.getByTestId('drop-overlay');
    await overlay.waitFor();
    assert.match(await overlay.innerText(), /Drop to open[\s\S]*1 Markdown file/);
    assert.equal(await overlay.evaluate((node) => getComputedStyle(node).pointerEvents), 'none', 'the overlay must not intercept the drop');
    await page.evaluate(() => window.reviewFixture.emit('drag-state', { active: false, documents: 0, folders: 0, images: 0, unsupported: 0 }));
    await overlay.waitFor({ state: 'detached' });
    const opensBefore = await page.evaluate(() => window.reviewFixture.calls.filter((call) => call === 'open_document_grant').length);
    await page.evaluate(() => window.reviewFixture.emit('drop-open', { grants: [{ token: 'dropped-token', kind: 'document' }], skipped: 0 }));
    await page.waitForFunction((before) => window.reviewFixture.calls.filter((call) => call === 'open_document_grant').length > before, opensBefore);
    // Several recovery copies: "Discard all" asks once more, then deletes each one.
    await page.goto(`${url}${url.includes('?') ? '&' : '?'}recovery=3`);
    const recovery = page.locator('#recovery-dialog'); await recovery.waitFor();
    await recovery.getByRole('button', { name: 'Discard all…' }).click();
    assert.equal(await recovery.locator('.recovery-list button').count(), 3, 'one click deletes nothing');
    await recovery.getByRole('button', { name: 'Delete all 3?' }).click();
    await recovery.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.reviewFixture.calls.filter((call) => call === 'discard_recovery').length), 3);
    assert.deepEqual(errors, [], 'UI lifecycle must not leave unhandled errors after teardown');
    console.log('Application lifecycle: cancel, recovery failure, recovery quit, save quit, render retry, and drag-to-open passed (simulated IPC)');
  } catch (error) {
    // biome-ignore lint/performance/useDomNodeTextContent: innerText reports the rendered text for the failure diagnostic
    if (page) console.error(await page.evaluate(() => ({ text: document.body.innerText.slice(0, 1000), calls: window.reviewFixture?.calls.slice(-12), paragraphs: [...document.querySelectorAll('.markdown-view p')].map((p) => p.outerHTML.slice(0, 400)) })));
    throw error;
  }
});
