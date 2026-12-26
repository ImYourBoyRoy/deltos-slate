#!/usr/bin/env node
/**
 * The phone's own documents, sharing and printing in the real shell, with
 * simulated IPC. Native behaviour is covered by mobile_library.rs.
 * `--shots <dir>` also writes screenshots and the printed PDF.
 */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined;

await withViteChromium(async ({ browser, origin }) => {
  /** @param {[number, number]} size @param {string} query */
  const open = async ([width, height], query) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/scripts/fixtures/mobile-document-fixture.html?${query}`);
    return { page, context, errors, name: `${width}x${height}` };
  };
  const calls = (page) => page.evaluate(() => /** @type {any} */ (window).libraryCalls);
  const targets = (page, selector) => page.locator(selector).evaluateAll((nodes) => nodes.map((node) => { const box = node.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height), node.textContent?.trim() || node.getAttribute('aria-label')]; }));

  await Promise.all([[393, 852], [360, 640], [852, 393]].map(async (size) => {
    const { page, context, errors, name } = await open(/** @type {[number, number]} */ (size), 'welcome=1&library=1');
    const shot = async (label) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${label}.png` }); };
    const screen = page.locator('dialog.library-screen');
    const row = (label) => screen.locator('.lib-row .lib-open', { hasText: label });
    const place = async (label) => {
      const places = screen.getByRole('button', { name: 'Folders, groups and tags' });
      if (await places.isVisible()) await places.tap();
      await screen.locator('.lib-place', { hasText: label }).tap();
      await page.waitForTimeout(300);
    };
    /** Press and hold selects the row; More has everything else. */
    const more = async (label) => {
      await row(label).dispatchEvent('pointerdown', { pointerType: 'touch', button: 0 });
      await page.waitForTimeout(480);
      await row(label).dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true });
      await row(label).dispatchEvent('click');
      await screen.getByRole('button', { name: 'More actions' }).tap();
    };
    const files = page.getByRole('button', { name: 'My documents', exact: true });
    await files.waitFor();
    await page.waitForTimeout(300);
    await shot('welcome');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name}: no sideways scroll`);
    await files.tap();
    await row('Ideas').waitFor();
    await page.waitForTimeout(300);
    await shot('files');

    // New note: one tap, saved at once in the default format, in the folder that is open.
    await place('trips');
    await screen.getByRole('button', { name: 'New note' }).tap();
    await screen.waitFor({ state: 'detached' });
    const created = (await calls(page)).find((call) => call.command === 'create_workspace_file');
    assert.deepEqual([created.args.folder, created.args.name], ['trips', 'Untitled.slate']);

    // Going back to the library is enough for the note to take the name of its first line.
    const writing = page.locator('.cm-live .cm-content');
    await writing.waitFor();
    await writing.press('ControlOrMeta+a');
    await page.keyboard.type('Packing list');
    await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
    await page.locator('dialog[open] [data-menu-id="files"]').tap();
    await screen.waitFor();
    await page.waitForFunction(() => /** @type {any} */ (window).libraryCalls.some((/** @type {any} */ call) => call.command === 'move_workspace_entry'));
    const named = (await calls(page)).find((call) => call.command === 'move_workspace_entry');
    assert.deepEqual([named.args.relativePath, named.args.newName], ['trips/Untitled.slate', 'Packing list.slate']);

    // Every row opens a menu by touch; deleting is recoverable, then final.
    await page.goto(page.url());
    await files.tap();
    await row('Ideas').waitFor();
    await more('Ideas');
    const menu = page.getByRole('menu', { name: 'Actions for Ideas.slate' });
    await menu.waitFor();
    const shifted = await page.evaluate(() => [...document.querySelectorAll('*')].filter((node) => node.scrollLeft > 0).map((node) => `${node.tagName}.${node.className} ${node.scrollLeft}`));
    assert.deepEqual(shifted, [], `${name}: nothing slides sideways`);
    await shot('row-menu');
    for (const [width, height, label] of await targets(page, '[role="menu"] [role="menuitem"]')) assert.ok(width >= 44 && height >= 44, `${name}: ${label} is ${width}x${height}`);
    assert.equal(await menu.getByRole('menuitem', { name: /Show in/ }).count(), 0);
    await menu.getByRole('menuitem', { name: 'Delete…' }).tap();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Ideas.slate?' });
    await confirm.getByText('where you can move it back').waitFor();
    await confirm.getByRole('button', { name: 'Delete', exact: true }).tap();
    await confirm.waitFor({ state: 'detached' });
    await place('Recently deleted');
    await more('Ideas');
    await page.getByRole('menuitem', { name: 'Delete…' }).tap();
    await page.getByRole('alertdialog', { name: 'Delete Ideas.slate forever?' }).getByRole('button', { name: 'Delete', exact: true }).tap();
    await row('Ideas').waitFor({ state: 'detached' });
    assert.deepEqual(errors, [], name);
    await context.close();
  }));

  // Load the exporter once, so the dev server's own reload is over before the calls are counted.
  const warm = await open([393, 852], 'library=1');
  for (let settled = false; !settled;) {
    await warm.page.evaluate(() => import(/** @type {string} */ ('/src/lib/html-export.ts')).then((module) => module.buildStandaloneHtml({ documentId: 'x', title: 'x', headingSlugs: [], profile: 'github', includeRemote: false, html: '<pre><code class="language-js">let a = 1;</code></pre><pre><code class="language-mermaid">graph TD\n  A --> B</code></pre>' })).then(() => { /** @type {any} */ (window).warm = true; })).catch(() => undefined);
    await warm.page.waitForTimeout(1500);
    settled = await warm.page.evaluate(() => /** @type {any} */ (window).warm === true).catch(() => false);
  }
  await warm.context.close();

  // An opened file: share it, keep it, print it.
  const { page, context, errors } = await open([393, 852], 'library=1');
  await page.locator('.markdown-view p').first().waitFor();
  const menuItem = async (id) => {
    await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
    await page.locator('dialog[open].app-menu-drawer').waitFor();
    if (shots && id === 'share') { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/menu.png` }); }
    await page.locator(`dialog[open] [data-menu-id="${id}"]`).tap();
  };
  for (const [label, writer] of [['Slate', 'export_textpack'], ['Web page', 'write_text_export'], ['Markdown text', 'write_text_export']]) {
    await menuItem('share');
    const share = page.getByRole('dialog', { name: 'Share document' });
    await share.getByRole('radio', { name: new RegExp(label) }).check({ force: true });
    if (shots && label === 'Slate') { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/share.png` }); }
    const before = (await calls(page)).length;
    await share.getByRole('button', { name: 'Share', exact: true }).tap();
    await share.waitFor({ state: 'detached' });
    assert.deepEqual((await calls(page)).slice(before).map((call) => call.command), ['begin_share', writer, 'share_exported'], label);
  }
  await menuItem('keep');
  await page.getByText('My document.').first().waitFor();
  if (shots) await page.screenshot({ path: `${shots}/kept.png` });
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open] [data-menu-id="share"]').waitFor();
  assert.equal(await page.locator('dialog[open] [data-menu-id="keep"]').count(), 0, 'a kept document is not kept twice');
  assert.deepEqual(errors, []);
  await context.close();

  // Editing low on the page. Android's keyboard covers the page without resizing
  // it, so a stand-in for the visual viewport shrinks the way the real one does.
  const typing = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await typing.addInitScript(() => {
    const visual = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: visual, configurable: true });
  });
  const edit = await typing.newPage();
  await edit.goto(`${origin}/scripts/fixtures/mobile-document-fixture.html?doc=1`);
  await edit.locator('.markdown-view p').first().waitFor();
  await edit.getByRole('button', { name: 'Write on the page' }).tap();
  const boxes = edit.locator('.cm-live .cm-live-task input[type=checkbox]');
  await boxes.first().waitFor();
  await edit.waitForTimeout(400);
  await edit.evaluate(() => /** @type {HTMLElement | null} */ (document.activeElement)?.blur());
  const ticked = await boxes.first().isChecked();
  await boxes.first().scrollIntoViewIfNeeded();
  await boxes.first().tap();
  await edit.waitForTimeout(300);
  assert.equal(await boxes.first().isChecked(), !ticked, 'a tap ticks the task');
  assert.equal(await edit.evaluate(() => /** @type {HTMLElement | null} */ (document.activeElement)?.isContentEditable ?? false), false, 'ticking a task does not open the keyboard');
  const target = await edit.evaluate(() => {
    const lines = [...document.querySelectorAll('.cm-live .cm-line')].filter((line) => (line.textContent ?? '').length > 12);
    const low = lines.map((line) => line.getBoundingClientRect()).find((rect) => rect.top > innerHeight - 340 && rect.bottom < innerHeight - 70);
    return low ? { x: low.left + 80, y: low.top + 14 } : null;
  });
  assert.ok(target, 'a line low on the page');
  await edit.touchscreen.tap(target.x, target.y);
  await edit.evaluate(() => {
    const visual = /** @type {any} */ (window.visualViewport);
    visual.height = innerHeight - 340;
    visual.dispatchEvent(new Event('resize'));
  });
  await edit.waitForTimeout(400);
  const line = await edit.evaluate(() => {
    const rect = getSelection()?.getRangeAt(0).getBoundingClientRect();
    return { top: rect?.top ?? 0, editable: /** @type {HTMLElement | null} */ (document.activeElement)?.isContentEditable, visible: innerHeight - 340, bar: document.querySelector('.phone-toolbar')?.getBoundingClientRect().top };
  });
  assert.ok(line.editable, 'the tapped line takes the caret');
  assert.ok(line.top > 0 && line.top < line.visible - 50, `the edited line stays above the keyboard (${line.top} of ${line.visible})`);
  assert.equal(line.bar, 0, 'the app bar stays in place');
  await edit.close();

  // Inserting with only a caret adds beside the paragraph; it never replaces it.
  for (const tool of ['Table', 'Image', 'Link']) {
    const page = await typing.newPage();
    await page.goto(`${origin}/scripts/fixtures/mobile-document-fixture.html?doc=1`);
    await page.locator('.markdown-view p').first().waitFor();
    const text = await page.locator('.markdown-view p').first().innerText();
    await page.getByRole('button', { name: 'Write on the page' }).tap();
    const paragraph = page.locator('.cm-live .cm-line', { hasText: text.slice(0, 24) }).first();
    await paragraph.waitFor();
    await paragraph.tap({ position: { x: 60, y: 12 } });
    await page.waitForTimeout(200);
    const button = page.locator('.phone-bar').getByRole('button', { name: tool, exact: true });
    await button.scrollIntoViewIfNeeded();
    await button.tap();
    const sheet = page.locator('#ribbon-insert-sheet');
    await sheet.waitFor();
    if (tool === 'Image') {
      assert.ok(await sheet.getByRole('button', { name: 'Choose a picture…' }).isVisible(), 'a picture can be chosen');
      if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/insert-image.png` }); }
      await sheet.getByLabel('Or a path or web address').fill('assets/new.png');
    }
    if (tool === 'Link') { await sheet.getByLabel('Link text').fill('added'); await sheet.getByLabel('URL').fill('https://example.com/added'); }
    await sheet.getByRole('button', { name: 'Insert', exact: true }).tap();
    await sheet.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Done writing' }).tap();
    await page.waitForTimeout(700);
    const after = await page.locator('.markdown-view p').allInnerTexts();
    assert.ok(after.some((entry) => entry.replace('added', '') === text), `${tool} keeps the paragraph: ${JSON.stringify(after.slice(0, 3))}`);
    await page.close();
  }

  // Bold with only a caret formats the word there, also one typed a moment ago.
  {
    const page = await typing.newPage();
    await page.goto(`${origin}/scripts/fixtures/mobile-document-fixture.html?doc=1`);
    await page.locator('.markdown-view p').first().waitFor();
    await page.getByRole('button', { name: 'Write on the page' }).tap();
    await page.locator('.cm-live .cm-line').first().waitFor();
    await page.locator('.cm-live .cm-content').focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('One zebra');
    const bold = page.locator('.phone-bar').getByRole('button', { name: 'Bold', exact: true });
    assert.equal(await bold.getAttribute('aria-pressed'), 'false', 'plain text does not light Bold');
    await bold.tap();
    await page.waitForTimeout(500);
    await page.keyboard.type('s');
    await page.waitForTimeout(300);
    assert.equal(await bold.getAttribute('aria-pressed'), 'true', 'Bold lights inside bold text');
    // Ticking a task right after typing somewhere else keeps both edits.
    const task = page.locator('.cm-live .cm-live-task input[type=checkbox]').first();
    await task.scrollIntoViewIfNeeded();
    const before = await task.isChecked();
    await task.tap();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.cm-live .cm-live-task input[type=checkbox]').first().isChecked(), !before, 'the tick counts while typing settles');
    await page.getByRole('button', { name: 'Done writing' }).tap();
    await page.waitForTimeout(700);
    const last = page.locator('.markdown-view p', { hasText: 'One zebras' });
    assert.equal(await last.locator('strong').allTextContents().then((all) => all.join()), 'zebras', 'only that word is bold, and typing went on inside it');
    await page.close();
  }
  await typing.close();

  // Printing: every page of the document, on white, without the app around it.
  const long = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark' });
  await long.addInitScript(() => { window.print = () => { /** @type {any} */ (window).printed = true; }; });
  await long.goto(`${origin}/scripts/fixtures/app-review.html`);
  await long.locator('.markdown-view p').first().waitFor();
  await long.evaluate(async () => {
    const { buildStandaloneHtml } = await import(/** @type {string} */ ('/src/lib/html-export.ts'));
    const { showPrintPage } = await import(/** @type {string} */ ('/src/lib/print-page.ts'));
    const { html } = await buildStandaloneHtml({ documentId: 'x', title: 'Long', headingSlugs: [], profile: 'github', includeRemote: false, paper: true,
      html: `<h1>Long</h1><pre><code class="language-mermaid">graph TD\n  A[Start] --> B[End]</code></pre>${Array.from({ length: 120 }, (_, index) => `<h2>Part ${index + 1}</h2><p>${'Words to fill the line. '.repeat(12)}</p>`).join('')}` });
    showPrintPage(html, true);
  });
  const pdf = await long.pdf({ format: 'A4', printBackground: true, ...(shots ? { path: `${shots}/print.pdf` } : {}) });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;
  assert.ok(pages >= 8, `the whole document prints (${pages} pages)`);
  await long.emulateMedia({ media: 'print' });
  const paper = await long.evaluate(() => {
    const host = document.querySelector('#print-page');
    const page = host.shadowRoot.querySelector('.page');
    return { app: getComputedStyle(document.querySelector('#app')).display, background: getComputedStyle(page).backgroundColor, svg: Boolean(page.querySelector('.diagram-output svg')), color: getComputedStyle(page.querySelector('p')).color };
  });
  assert.deepEqual([paper.app, paper.background, paper.svg], ['none', 'rgb(255, 255, 255)', true]);
  // Without that page (a print started by the browser itself) the reader still flows.
  await long.evaluate(() => import(/** @type {string} */ ('/src/lib/print-page.ts')).then((module) => module.clearPrintPage()));
  const flow = await long.evaluate(() => [getComputedStyle(document.querySelector('.app-shell')).overflow, getComputedStyle(document.querySelector('.markdown-view')).display]);
  assert.deepEqual(flow, ['visible', 'block']);
  console.log(`phone library gate: ok (${pages} printed pages)`);
});
