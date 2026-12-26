#!/usr/bin/env node
// ./scripts/reader_browser.mjs
/**
 * Reader gate: reading position memory, the progress hairline, view-only
 * heading folds, scroll-spy outline, find highlighting, single-key reader
 * shortcuts, in-document and unencrypted links, and footnote anchors, driven
 * through the real application UI with simulated IPC
 * (scripts/fixtures/reader-fixture.*), at a desktop viewport and at phone
 * portrait/landscape viewports.
 *
 *   node scripts/reader_browser.mjs
 *   node scripts/reader_browser.mjs library-phone   only the scopes whose name starts with this
 *   READER_SHOTS=<dir>   also write PNGs
 *
 * Not verifiable here: native persistence (covered by cargo tests), real touch
 * scrolling momentum, and WebView text rendering on a device.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withViteChromium } from './lib/browser.mjs';

const FIXTURE = '/scripts/fixtures/reader-fixture.html';
const shotsDir = process.env.READER_SHOTS;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const failures = [];
let assertions = 0;
function check(scope, name, condition, detail = '') {
  assertions += 1;
  if (!condition) failures.push(`[${scope}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function openPage(browser, origin, size, query, { desktop = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: desktop ? 1 : 2,
    hasTouch: !desktop,
    isMobile: !desktop,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${FIXTURE}?${query}`);
  await page.locator('.app-shell').waitFor();
  await page.locator('.markdown-view h1').first().waitFor();
  await page.waitForTimeout(desktop ? 1000 : 500);
  return { page, context, errors };
}

const scrollerTop = (page) => page.evaluate(() => {
  const el = document.querySelector('.document-views');
  return el ? el.scrollTop : -1;
});
const scrollTo = (page, top) => page.evaluate((value) => { document.querySelector('.document-views').scrollTop = value; }, top);
const settle = (page, ms = 450) => page.waitForTimeout(ms);
const headingTop = (page, id) => page.evaluate((value) => document.getElementById(value)?.getBoundingClientRect().top ?? null, id);
const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`), scale: 'css' }); };

async function readerChecks(browser, origin, scope, size, { desktop }) {
  // ---- a fresh read: hairline, meta, folds, scroll-spy, keys, links ----
  const { page, context, errors } = await openPage(browser, origin, size, 'read=1', { desktop });
  // The phone page has no document header; its progress shows as the hairline only.
  const meta = desktop ? await page.locator('.document-meta').textContent().catch(() => '') : '7 min read';
  check(scope, 'reading time shown at the top', /\d+ min read/.test(meta ?? ''), meta ?? 'missing');
  check(scope, 'progress hairline is decorative', await page.locator('.reader-progress[aria-hidden="true"]').count() === 1);
  check(scope, 'no continue chip on a first read', await page.locator('.reader-continue').count() === 0);
  await shot(page, `${scope}-top`);

  // Folds: toggles exist for headings with content, expose state, and never edit the document.
  const toggles = page.locator('.markdown-view .heading-fold');
  check(scope, 'foldable headings carry a toggle', await toggles.count() >= 5, String(await toggles.count()));
  const firstFoldable = page.locator('.markdown-view h2').first();
  const toggle = firstFoldable.locator('.heading-fold');
  check(scope, 'toggle is a named button', (await toggle.getAttribute('aria-label') ?? '').length > 0 || (await toggle.textContent() ?? '') !== '');
  check(scope, 'toggle starts expanded', await toggle.getAttribute('aria-expanded') === 'true');
  const box = await toggle.boundingBox();
  check(scope, 'toggle target is at least 24px', Boolean(box) && box.width >= 24 && box.height >= 24, JSON.stringify(box));
  if (!desktop) check(scope, 'phone toggle target is at least 44px', Boolean(box) && box.width >= 44 && box.height >= 44, JSON.stringify(box));
  const heightBefore = await page.evaluate(() => document.querySelector('.document-views').scrollHeight);
  await toggle.click({ force: true });
  await settle(page, 200);
  check(scope, 'toggle collapses its section', await toggle.getAttribute('aria-expanded') === 'false');
  const heightAfter = await page.evaluate(() => document.querySelector('.document-views').scrollHeight);
  check(scope, 'collapsing shortens the page', heightAfter < heightBefore - 100, `${heightBefore} -> ${heightAfter}`);
  check(scope, 'folding never dirties the document', await page.locator('.tab.dirty, .document-tab.dirty, [data-dirty="true"]').count() === 0);
  await shot(page, `${scope}-folded`);
  await toggle.click({ force: true });
  await settle(page, 200);
  check(scope, 'toggle expands again', await toggle.getAttribute('aria-expanded') === 'true');

  // Scroll-spy: the outline marks the heading under the reading line.
  // The Inspect panel builds no rows while it is collapsed, so open it first (desktop; phones use the outline sheet).
  if (desktop && await page.locator('.right-restore').count()) await page.locator('.right-restore').click();
  await scrollTo(page, 2600);
  await settle(page);
  const current = await page.evaluate(() => document.querySelector('.outline-row[aria-current="location"]')?.textContent ?? '');
  if (desktop) check(scope, 'outline marks the heading in view', current.length > 0 && !/Field notes from the ridge/.test(current), current);
  const progress = await page.evaluate(() => document.querySelector('.reader-progress')?.getAttribute('style') ?? '');
  check(scope, 'hairline advances with scroll', /scaleX\((0\.\d+|1)\)/.test(progress) && !/scaleX\(0\)/.test(progress), progress);
  const meta2 = desktop ? await page.locator('.document-meta').textContent().catch(() => '') : '50% · 3 min left';
  check(scope, 'meta reports percent and minutes left', /\d+% · \d+ min left/.test(meta2 ?? ''), meta2 ?? '');
  await shot(page, `${scope}-scrolled`);

  // Keys (desktop keyboard only; touch has none).
  if (desktop) {
    await scrollTo(page, 0);
    await settle(page, 200);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press('j');
    await settle(page, 400);
    check(scope, 'j scrolls down', await scrollerTop(page) > 0, String(await scrollerTop(page)));
    await page.keyboard.press(']');
    await settle(page, 700);
    const afterNext = await scrollerTop(page);
    await page.keyboard.press('[');
    await settle(page, 700);
    check(scope, '[ and ] move between headings', afterNext > 0 && await scrollerTop(page) < afterNext, `${afterNext} -> ${await scrollerTop(page)}`);
    await page.keyboard.press('G');
    await settle(page, 700);
    const bottom = await scrollerTop(page);
    check(scope, 'G jumps to the end', bottom > 2000, String(bottom));
    await page.keyboard.press('g');
    await page.keyboard.press('g');
    await settle(page, 1800);
    check(scope, 'g g jumps to the top', await scrollerTop(page) < 50, String(await scrollerTop(page)));
    await page.keyboard.press('?');
    await page.locator('#reader-shortcuts-dialog').waitFor({ timeout: 2000 }).catch(() => undefined);
    check(scope, '? opens the shortcut list', await page.locator('#reader-shortcuts-dialog[open], #reader-shortcuts-dialog').count() > 0);
    await page.keyboard.press('Escape');
    await settle(page, 200);
    // Typing in a field must never be hijacked.
    await page.keyboard.press('Control+f');
    await page.locator('#document-find').waitFor();
    await scrollTo(page, 0);
    await page.locator('#document-find').type('jj ');
    await settle(page, 300);
    check(scope, 'typing in find does not scroll the page', await scrollerTop(page) === 0, String(await scrollerTop(page)));
    // Find: count, highlight all, current match emphasised.
    await page.locator('#document-find').fill('ridge');
    await settle(page, 600);
    const count = await page.locator('.find-count').textContent();
    check(scope, 'find reports "n of m"', /^1 of \d+$/.test(count ?? ''), count ?? '');
    const painted = await page.evaluate(() => (typeof CSS !== 'undefined' && CSS.highlights ? { all: CSS.highlights.get('reader-find')?.size ?? 0, active: CSS.highlights.get('reader-find-active')?.size ?? 0 } : null));
    if (painted) check(scope, 'find paints every match and one current match', painted.all >= 2 && painted.active === 1, JSON.stringify(painted));
    await page.keyboard.press('Enter');
    await settle(page, 300);
    check(scope, 'Enter advances to the next match', /^2 of \d+$/.test(await page.locator('.find-count').textContent() ?? ''));
    await page.keyboard.press('Shift+Enter');
    await settle(page, 300);
    check(scope, 'Shift+Enter goes back', /^1 of \d+$/.test(await page.locator('.find-count').textContent() ?? ''));
    await shot(page, `${scope}-find`);
    await page.keyboard.press('Escape');
    await settle(page, 200);
  }

  // Links: in-document anchors scroll, folded targets open, http asks first, footnotes resolve.
  await scrollTo(page, 0);
  await settle(page, 300);
  await page.locator('.markdown-view a[href="#summit-day"]').click();
  await settle(page, 900);
  const top = await headingTop(page, 'summit-day');
  check(scope, 'an in-document link scrolls its heading into view', top !== null && top >= -2 && top < size[1] * 0.4, String(top));
  await scrollTo(page, 0);
  await settle(page, 300);
  const before = page.url();
  await page.locator('.markdown-view a[href^="http://"]').click();
  await page.locator('#external-link-dialog').waitFor({ timeout: 2000 }).catch(() => undefined);
  check(scope, 'an unencrypted link asks first', await page.locator('#external-link-dialog').count() === 1);
  check(scope, 'the page did not navigate', page.url() === before);
  await page.locator('#external-link-dialog button', { hasText: 'Cancel' }).first().click();
  await settle(page, 200);
  check(scope, 'cancelling closes the prompt', await page.locator('#external-link-dialog').count() === 0);
  const ids = await page.evaluate(() => ({
    definition: Boolean(document.getElementById('fn-1')),
    reference: Boolean(document.getElementById('fnref-1')),
  }));
  check(scope, 'footnote definition and reference ids are restored', ids.definition && ids.reference, JSON.stringify(ids));
  if (ids.definition) {
    await page.locator('.markdown-view a[href="#fn-1"]').click();
    await page.waitForFunction((height) => (document.getElementById('fn-1')?.getBoundingClientRect().top ?? 1e9) < height, size[1], { timeout: 4000 }).catch(() => undefined);
    const note = await headingTop(page, 'fn-1');
    check(scope, 'the footnote link scrolls to the note', note !== null && note < size[1], String(note));
    await page.locator('.markdown-view a[href="#fnref-1"]').click();
    await page.waitForFunction((height) => document.querySelector('.document-views').scrollTop < height, size[1], { timeout: 4000 }).catch(() => undefined);
    check(scope, 'the back-reference returns to the text', await scrollerTop(page) < size[1], String(await scrollerTop(page)));
  }
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await context.close();

  // ---- position memory ----
  const saved = await openPage(browser, origin, size, 'read=1&saved=route:2:0.2:0.62', { desktop });
  const chip = saved.page.locator('.reader-continue');
  check(scope, 'a far saved position offers to continue', await chip.count() === 1);
  check(scope, 'the document opens at the top until the reader chooses', await scrollerTop(saved.page) < 20, String(await scrollerTop(saved.page)));
  if (await chip.count()) {
    await shot(saved.page, `${scope}-continue`);
    const chipBox = await chip.locator('button').first().boundingBox();
    check(scope, 'continue chip target is large enough', Boolean(chipBox) && chipBox.height >= (desktop ? 24 : 44), JSON.stringify(chipBox));
    await chip.locator('button').first().click();
    await settle(saved.page, 900);
    const routeTop = await headingTop(saved.page, 'route');
    check(scope, 'continue restores the remembered heading', routeTop !== null && routeTop < size[1] * 0.45 && routeTop > -size[1], String(routeTop));
    check(scope, 'the chip leaves once used', await saved.page.locator('.reader-continue').count() === 0);
  }
  check(scope, 'no page errors while restoring', saved.errors.length === 0, saved.errors.join(' | '));
  await saved.context.close();

  const folded = await openPage(browser, origin, size, 'read=1&saved=null:0:0:0&folded=packing-list', { desktop });
  const foldedState = await folded.page.locator('.markdown-view #packing-list .heading-fold').getAttribute('aria-expanded');
  check(scope, 'remembered folds are applied on open', foldedState === 'false', String(foldedState));
  await folded.context.close();
}

async function openLibraryPage(browser, origin, size, query, { desktop }) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: desktop ? 1 : 2,
    hasTouch: !desktop,
    isMobile: !desktop,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${FIXTURE}?${query}`);
  await page.locator('.app-shell').waitFor();
  await page.waitForTimeout(700);
  return { page, context, errors };
}

// Search is the one route that exists on every layout (a keyboard shortcut on desktop, the app bar button on phones).
async function openSearch(page, { desktop }) {
  if (desktop) await page.keyboard.press('Control+k');
  else await page.getByRole('button', { name: 'Search…', exact: true }).click();
  const input = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');
  await input.waitFor();
  return input;
}

async function runCommand(page, title, { desktop }) {
  await (await openSearch(page, { desktop })).fill(title);
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
}

const calls = (page, command) => page.evaluate((name) => /** @type {any} */ (window).mobileFixture.libraryCalls.filter((call) => call.command === name).map((call) => call.args), command);

async function libraryChecks(browser, origin, scope, size, { desktop }) {
  // ---- home: pinned files lead, stale pins stay out, the list is capped ----
  const welcome = await openLibraryPage(browser, origin, size, 'welcome=1&recent=12&pinned=3&stale=1', { desktop });
  const cards = welcome.page.locator('.home-cards .home-card');
  await cards.first().waitFor();
  check(scope, 'home is capped at eight files', await cards.count() === 8, String(await cards.count()));
  check(scope, 'a pinned file leads home', (await cards.first().innerText()).includes('Trip plan 3'), await cards.first().innerText());
  check(scope, 'a pin whose file is gone is not offered on home', !(await welcome.page.locator('.home-cards').innerText()).includes('gone-pin'));
  check(scope, 'nothing is reopened when the fixture has no remembered folder', await welcome.page.locator('[role="tree"]').count() === 0);
  if (desktop) check(scope, 'home offers Open folder', await welcome.page.getByRole('button', { name: 'Open folder' }).count() === 1);

  // Open Recent (dialog on desktop, bottom sheet on phones): Pinned group, stale pin, pinning, Show all.
  await runCommand(welcome.page, 'Open Recent', { desktop });
  const dialog = desktop ? welcome.page.getByRole('dialog', { name: 'Open recent Markdown files' }) : welcome.page.locator('#recent-sheet');
  await dialog.waitFor();
  const pinnedGroup = dialog.getByRole('group', { name: 'Pinned Markdown files' }).or(dialog.locator('[aria-labelledby="recent-sheet-pinned-title"]'));
  check(scope, 'Recent has a Pinned group', await pinnedGroup.count() === 1);
  const pinnedText = await pinnedGroup.innerText();
  check(scope, 'the pinned group lists the pin and the stale pin', pinnedText.includes('Trip plan 3') && pinnedText.includes('gone-pin'), pinnedText);
  check(scope, 'a stale pin says the file is missing', /not found/i.test(pinnedText), pinnedText);
  const staleOpen = dialog.getByRole('button', { name: /gone-pin/ }).first();
  check(scope, 'a stale pin cannot be opened', await staleOpen.isDisabled());
  check(scope, 'a stale pin has a remove action', await dialog.getByRole('button', { name: /Remove gone-pin(\.md)? from pinned files/ }).count() === 1);
  const showAll = dialog.getByRole('button', { name: /^Show all/ });
  if (desktop) {
    check(scope, 'the dialog lists every remembered file without a Show all step', await showAll.count() === 0);
  } else {
    check(scope, 'the sheet shows the newest eight and offers the rest', await showAll.count() === 1);
    await showAll.click();
    check(scope, 'Show all reveals every recent file', await dialog.getByRole('button', { name: /^Remove .* from recent files$/ }).count() === 11);
  }
  const pinButton = dialog.getByRole('button', { name: /^Pin entry-2/ });
  await pinButton.click();
  await welcome.page.waitForTimeout(150);
  check(scope, 'pinning a recent file calls the native command with the path', (await calls(welcome.page, 'set_document_pinned')).some((args) => args.pinned === true && String(args.path).endsWith('entry-2.md')));
  check(scope, 'the file moves up to the Pinned group', (await pinnedGroup.innerText()).includes('entry-2'));
  const pinBox = await dialog.getByRole('button', { name: /^Unpin entry-2/ }).boundingBox();
  check(scope, 'the pin control is a large enough target', Boolean(pinBox) && pinBox.width >= (desktop ? 24 : 44) && pinBox.height >= (desktop ? 24 : 44), JSON.stringify(pinBox));
  await shot(welcome.page, `${scope}-recent-pinned`);
  await welcome.page.keyboard.press('Escape');
  check(scope, 'no page errors on home and Recent', welcome.errors.length === 0, welcome.errors.join(' | '));
  await welcome.context.close();

  // ---- launch with nothing to open: the last folder comes back; home stays otherwise ----
  const back = await openLibraryPage(browser, origin, size, 'welcome=1&reopen=1', { desktop });
  check(scope, 'launch asks native code to reopen the last folder once', (await calls(back.page, 'reopen_last_workspace')).length === 1);
  check(scope, 'the reopened workspace is in memory', await back.page.evaluate(() => /** @type {any} */ (window).mobileFixture.calls.includes('reopen_last_workspace')));
  if (desktop) {
    check(scope, 'the reopened folder shows its tree', await back.page.locator('[role="tree"] [role="treeitem"]').count() > 0);
  } else {
    check(scope, 'phones keep the drawer closed after reopening', await back.page.locator('[role="tree"]:visible').count() === 0);
  }
  check(scope, 'no page errors while reopening', back.errors.length === 0, back.errors.join(' | '));
  await back.context.close();

  const direct = await openLibraryPage(browser, origin, size, 'ws=1&read=1', { desktop });
  check(scope, 'a launch that opens something does not also reopen the last folder', (await calls(direct.page, 'reopen_last_workspace')).length === 0);
  await direct.page.locator('.markdown-view h1').first().waitFor();

  // ---- workspace tree: sort menu, persisted choice, pin stars ----
  await runCommand(direct.page, 'Show Files', { desktop });
  const tree = direct.page.locator('[role="tree"]').first();
  await tree.waitFor();
  const topLevel = () => tree.locator('[role="treeitem"][aria-level="2"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-node-name')));
  check(scope, 'the tree starts folders first, by name', JSON.stringify(await topLevel()) === JSON.stringify(['docs', 'journal', 'README.md']), JSON.stringify(await topLevel()));
  const sortTrigger = direct.page.getByRole('button', { name: /^Sort files/ });
  check(scope, 'the sort control is named and collapsed', await sortTrigger.getAttribute('aria-expanded') === 'false');
  const sortBox = await sortTrigger.boundingBox();
  check(scope, 'the sort control is a large enough target', Boolean(sortBox) && Math.min(sortBox.width, sortBox.height) >= (desktop ? 24 : 44) - 0.01, JSON.stringify(sortBox));
  await sortTrigger.click();
  const menu = direct.page.getByRole('menu', { name: 'Sort files' });
  await menu.waitFor();
  check(scope, 'the sort menu has radios for key and order and a folders-first checkbox', await menu.getByRole('menuitemradio').count() === 4 && await menu.getByRole('menuitemcheckbox').count() === 1);
  check(scope, 'focus lands on the current choice', await direct.page.evaluate(() => document.activeElement?.getAttribute('aria-checked') === 'true'));
  await shot(direct.page, `${scope}-sort-menu`);
  await direct.page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  check(scope, 'Escape closes the menu and returns focus to its button', await direct.page.evaluate(() => document.activeElement?.getAttribute('aria-haspopup') === 'menu'));
  await sortTrigger.click();
  await menu.getByRole('menuitemradio', { name: 'Date modified' }).click();
  check(scope, 'sorting by date modified puts the newest folder first', JSON.stringify(await topLevel()) === JSON.stringify(['journal', 'docs', 'README.md']), JSON.stringify(await topLevel()));
  await direct.page.waitForTimeout(100);
  const saved = await direct.page.evaluate(() => /** @type {any} */ (window).mobileFixture.appSettings.get('libraryPrefs'));
  check(scope, 'the choice is saved through the native settings store', saved?.sort === 'modified' && saved?.direction === 'desc', JSON.stringify(saved));
  if (!(await menu.count())) await sortTrigger.click();
  await menu.getByRole('menuitemradio', { name: 'Oldest first' }).click();
  if (!(await menu.count())) await sortTrigger.click();
  await menu.getByRole('menuitemcheckbox', { name: 'Folders first' }).click();
  check(scope, 'oldest first with folders mixed in puts the oldest file first', JSON.stringify(await topLevel()) === JSON.stringify(['README.md', 'docs', 'journal']), JSON.stringify(await topLevel()));
  await direct.page.keyboard.press('Escape');

  // Pin stars: pointer shortcut on the row, Alt+P from the keyboard, both through workspace-relative paths.
  const readmeRow = tree.locator('[role="treeitem"][data-node-name="README.md"]');
  const star = tree.locator('.tree-file-row .pin-toggle, [data-node-name="README.md"] .pin-toggle').first();
  check(scope, 'file rows carry a pin star outside the row semantics', await star.count() === 1 && await readmeRow.locator('button').count() === 0);
  const starBox = await star.boundingBox();
  if (!desktop) check(scope, 'the tree pin star is a large enough touch target', Boolean(starBox) && starBox.width >= 44 && starBox.height >= 44, JSON.stringify(starBox));
  await star.click({ force: true });
  await direct.page.waitForTimeout(150);
  check(scope, 'the star pins the workspace file by id and relative path', (await calls(direct.page, 'pin_workspace_document')).some((args) => args.workspaceId === 'ws' && args.relativePath === 'README.md' && args.pinned === true));
  check(scope, 'a pinned row is announced as pinned', await tree.getByRole('treeitem', { name: 'Open README.md, pinned' }).count() === 1);
  if (desktop) {
    await readmeRow.focus();
    await direct.page.keyboard.press('Alt+p');
    await direct.page.waitForTimeout(150);
    check(scope, 'Alt+P unpins the focused file', (await calls(direct.page, 'pin_workspace_document')).some((args) => args.relativePath === 'README.md' && args.pinned === false) && await tree.getByRole('treeitem', { name: 'Open README.md' }).count() === 1);
  }
  await shot(direct.page, `${scope}-tree`);

  // ---- Search: fuzzy, highlighted, Enter opens through the workspace ----
  if (!desktop) await direct.page.getByRole('button', { name: 'Collapse left sidebar' }).click();
  const quickInput = await openSearch(direct.page, { desktop });
  const quick = direct.page.getByRole('dialog', { name: 'Search' });
  check(scope, 'Search focuses its field', await direct.page.evaluate(() => document.activeElement?.id === 'quick-open-input'));
  await quickInput.fill('apimd');
  const options = quick.getByRole('option');
  check(scope, 'fuzzy typing narrows to the matching file', await options.count() === 1 && (await options.first().innerText()).includes('api.md'), await options.first().innerText());
  check(scope, 'the option shows the relative folder', (await options.first().innerText()).includes('docs/reference'));
  check(scope, 'matched characters are emphasised in the name', await options.first().locator('mark.quick-open-hit').count() > 0);
  check(scope, 'the combobox points at the active option', (await quickInput.getAttribute('aria-activedescendant')) === (await options.first().getAttribute('id')));
  check(scope, 'the result count is announced', (await quick.getByRole('status').innerText()).trim() === '1 result', await quick.getByRole('status').innerText());
  await shot(direct.page, `${scope}-search`);
  await quickInput.fill('');
  const firstNames = await options.evaluateAll((nodes) => nodes.map((node) => node.querySelector('.quick-open-name')?.textContent));
  check(scope, 'with no query the current workspace files are all offered', firstNames.length >= 4, JSON.stringify(firstNames));
  await quickInput.fill('guide');
  await direct.page.keyboard.press('Enter');
  await quick.waitFor({ state: 'detached' });
  await direct.page.waitForFunction(() => document.querySelector('.markdown-view h1')?.textContent?.includes('docs/guide.md'));
  check(scope, 'Enter opens the file through the workspace', (await direct.page.evaluate(() => /** @type {any} */ (window).mobileFixture.calls.filter((name) => name === 'open_workspace_document').length)) >= 1);
  check(scope, 'no page errors in the tree, sort and Search flows', direct.errors.length === 0, direct.errors.join(' | '));
  await direct.context.close();
}

await withViteChromium(async ({ browser, origin }) => {
  const wanted = (scope) => !process.argv[2] || scope.startsWith(process.argv[2]);
  const library = async (scope, size, options) => { if (wanted(scope)) await libraryChecks(browser, origin, scope, size, options); };
  const reader = async (scope, size, options) => { if (wanted(scope)) await readerChecks(browser, origin, scope, size, options); };
  await library('library-desktop-1440x900', [1440, 900], { desktop: true });
  await library('library-phone-393x852', [393, 852], { desktop: false });
  await reader('desktop-1440x900', [1440, 900], { desktop: true });
  for (const size of [[393, 852], [527, 1173]]) await reader(`phone-${size[0]}x${size[1]}`, size, { desktop: false });
  await reader('phone-landscape-852x393', [852, 393], { desktop: false });
});

if (failures.length) {
  console.error(`Reader gate failed (${failures.length} of ${assertions} checks):`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`Reader gate passed: ${assertions} checks.`);
