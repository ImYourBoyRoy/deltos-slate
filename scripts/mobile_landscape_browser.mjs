#!/usr/bin/env node
/**
 * Phone-landscape layout gate (<html data-layout="short">), simulated IPC.
 *
 * Runs the real app (scripts/fixtures/mobile-landscape-fixture.*) in touch,
 * mobile-emulated Chromium at the landscape phone sizes and asserts the shell
 * contract: 48px app bar with a title that opens the document switcher, no tab
 * strip, restore chips or bottom bar, the app menu drawer (View: Rendered | Raw |
 * Split), full-screen reader, full height Files/Inspect drawers, system Back, plus Split, dialogs, simulated
 * cutout insets, the rotation round trip and an untouched desktop shell.
 * Document content, the editing bar and media belong to other areas: only
 * overflow, touch-target and survival checks run for them.
 *
 * Set LANDSCAPE_SHOTS=<dir> to also write screenshots for visual review.
 * env(safe-area-inset-*) is always 0 in desktop Chromium: insets are simulated
 * by overriding the --safe-* custom properties. Real cutouts, the on-screen
 * keyboard, IME and the real system Back gesture can only be checked on a device.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { withViteChromium } from './lib/browser.mjs';
import { auditShellStylesheet, makeChecks, near, openFilesDrawer, openMenu, pageMetrics, rectOf, runDocumentShell, runWelcomeShell, settle, undersizedControls } from './lib/mobile-shell-gate.mjs';

const SHOTS = process.env.LANDSCAPE_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const FIXTURE = '/scripts/fixtures/mobile-landscape-fixture.html';
const VIEWPORTS = [[640, 360], [740, 360], [852, 393], [915, 412], [1173, 527]];
const { check, failures } = makeChecks();
const checks = makeChecks();
const verify = checks.check;

/** Static guard: every selector in the landscape stylesheet is scoped to `short`. */
function auditStylesheetScope() {
  const css = readFileSync(new URL('../src/styles/mobile-landscape.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const preludes = [...css.matchAll(/([^{}]+)\{/g)].map((match) => match[1].trim()).filter((prelude) => prelude && !prelude.startsWith('@'));
  const unscoped = preludes.flatMap((prelude) => prelude.split(/,(?![^(]*\))/)).map((part) => part.trim()).filter((part) => !part.startsWith(":root[data-layout='short']"));
  verify('mobile-landscape.css: every selector is scoped to :root[data-layout=\'short\']', unscoped.length === 0, unscoped.slice(0, 3).join(' | '));
  verify('mobile-landscape.css: no !important', !/!important/.test(css));
}

async function newPage(browser, origin, [width, height], query = '') {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2.6, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.errors = errors;
  await page.goto(`${origin}${FIXTURE}${query}`);
  return page;
}
async function openDocument(browser, origin, size, query = '') {
  const page = await newPage(browser, origin, size, query);
  await page.locator('.markdown-view p').first().waitFor();
  return page;
}
async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' });
}
async function setRead(page) {
  const read = page.getByRole('button', { name: /Read — switch/ });
  if (await read.count()) { await read.tap(); await settle(page, 250); }
}

/** Rendered/Raw from the app bar toggle (not while editing), Split from the menu's View control. */
async function setView(page, mode, wait = 600) {
  if (mode === 'split') {
    await openMenu(page, 400);
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('radio', { name: 'Split' }).tap();
  } else {
    await page.getByRole('button', { name: mode === 'source' ? 'Switch to Raw view' : 'Switch to Rendered view' }).tap();
  }
  await settle(page, wait);
}
/** Does the app menu offer Split right now (landscape only)? Leaves the menu closed. */
async function splitOffered(page) {
  await openMenu(page, 400);
  const offered = (await page.getByRole('dialog', { name: 'Menu' }).getByRole('radio', { name: 'Split' }).count()) === 1;
  await page.keyboard.press('Escape'); await settle(page, 350);
  return offered;
}

/** Where each pane is in the document (source lines), through the app's own source-map code. */
const panePositions = (page) => page.evaluate(() => window.__splitGate.positions());
const lineGap = (positions) => Math.abs(positions.renderedLine - positions.sourceLine);

/**
 * A real touch pan inside a pane: touchStart, a stream of touchMove events and touchEnd through the browser's
 * input pipeline (the pane scrolls through the compositor exactly as a finger drag would). `distance` > 0 moves
 * the finger up (scrolls down); long distances are done as several swipes.
 */
async function touchPan(page, cdp, selector, distance) {
  const box = await rectOf(page, selector);
  const x = Math.round(box.left + box.width / 2);
  const down = distance > 0;
  // A drag shorter than the touch slop is a tap (and a tap on the figure opens the media preview).
  if (Math.abs(distance) < 48) return;
  const swipe = Math.max(80, Math.round(box.height * 0.6));
  let left = Math.abs(distance);
  while (left > 0) {
    const step = Math.max(48, Math.min(swipe, left));
    const from = Math.round(box.top + box.height * (down ? 0.85 : 0.15));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
    for (let moved = 12; moved < step; moved += 12) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + (down ? -moved : moved) }] });
      await page.waitForTimeout(12);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + (down ? -step : step) }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(120);
    left -= step;
  }
  await settle(page, 450);
}

/** Select `probe` inside `selector` with a real pointer drag. Returns false when it is not on screen. */
async function dragSelect(page, selector, probe) {
  const box = await page.evaluate(({ selector, probe }) => {
    const root = document.querySelector(selector);
    const frame = root.closest('.rendered-pane, .source-pane').getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = /** @type {Text} */ (node).data.indexOf(probe);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + probe.length);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const first = rects[0]; const last = rects[rects.length - 1];
      if (!first || first.top < frame.top + 2 || last.bottom > frame.bottom - 2) continue;
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
    }
    return null;
  }, { selector, probe });
  if (!box) return false;
  await page.mouse.move(box.x1, box.y1); await page.mouse.down();
  await page.mouse.move(box.x2, box.y2, { steps: 6 }); await page.mouse.up();
  return true;
}
const rawMirror = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-mirror-selection')].filter((element) => !element.parentElement.closest('.cm-mirror-selection')).map((element) => element.textContent).join(''));
const renderedMirror = (page) => page.evaluate(() => { const highlight = CSS.highlights?.get('markdown-source-selection'); return highlight ? [...highlight].map((range) => range.toString()).join('') : ''; });

/** Landscape Split: linked scrolling (touch), the app-menu switch, and two-way mirrored selection. */
async function runSplitLinking(page, tag) {
  const cdp = await page.context().newCDPSession(page);
  const start = await panePositions(page);
  verify(`${tag}: Split opens with both panes at the same document position`, lineGap(start) <= 1, JSON.stringify(start));

  await touchPan(page, cdp, '.rendered-pane', 520);
  let p = await panePositions(page);
  verify(`${tag}: a touch pan of the rendered pane moves the Raw pane to the same source line`, p.renderedTop > 300 && p.sourceTop > 0 && lineGap(p) <= 1, JSON.stringify(p));
  await touchPan(page, cdp, '.source-pane', 330);
  p = await panePositions(page);
  verify(`${tag}: a touch pan of the Raw pane moves the rendered pane to the same source line`, lineGap(p) <= 1 && p.renderedTop > 300, JSON.stringify(p));
  await touchPan(page, cdp, '.rendered-pane', -Math.round(p.renderedTop) - 48);
  p = await panePositions(page);
  verify(`${tag}: panning back up returns both panes to the start`, p.renderedTop <= 60 && p.sourceTop <= 30 && lineGap(p) <= 1, JSON.stringify(p));

  // Link scrolling lives in the app menu's Reading section while Split is showing.
  await openMenu(page, 400);
  const dialog = page.getByRole('dialog', { name: 'Menu' });
  const toggle = dialog.getByRole('switch', { name: /Link scrolling/ });
  verify(`${tag}: the app menu offers a Link scrolling switch in Split, on by default`, (await toggle.count()) === 1 && (await toggle.getAttribute('aria-checked')) === 'true');
  await toggle.tap(); await settle(page, 300);
  verify(`${tag}: the switch turns Link scrolling off and keeps the menu open`, (await toggle.getAttribute('aria-checked')) === 'false' && (await dialog.count()) === 1);
  const stored = await page.evaluate(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); return window.__splitGate.settings.get('splitLinkScroll'); });
  verify(`${tag}: the preference is persisted through the settings boundary`, stored === false, JSON.stringify(stored));
  await page.keyboard.press('Escape'); await settle(page, 450);
  const before = await panePositions(page);
  await touchPan(page, cdp, '.rendered-pane', 520);
  const apart = await panePositions(page);
  verify(`${tag}: with Link scrolling off the Raw pane does not follow`, apart.renderedTop > before.renderedTop + 300 && Math.abs(apart.sourceTop - before.sourceTop) <= 2, JSON.stringify({ before, apart }));
  await openMenu(page, 400);
  await dialog.getByRole('switch', { name: /Link scrolling/ }).tap(); await settle(page, 300);
  await page.keyboard.press('Escape'); await settle(page, 700);
  p = await panePositions(page);
  verify(`${tag}: turning Link scrolling back on re-aligns the panes`, lineGap(p) <= 1, JSON.stringify(p));

  // Two-way mirrored selection with the pointer (the phone's Raw pane is read-only).
  await touchPan(page, cdp, '.rendered-pane', 700);
  const plain = 'adds more height';
  const picked = await dragSelect(page, '.rendered-pane .markdown-view', plain);
  await settle(page, 350);
  verify(`${tag}: selecting text in the rendered pane paints exactly that text in the Raw pane`, picked && (await rawMirror(page)) === plain, JSON.stringify(await rawMirror(page)));
  const hasFocus = await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-editor')));
  verify(`${tag}: the mirror leaves the read-only Raw pane unfocused (no keyboard)`, !hasFocus);
  await page.evaluate(() => getSelection().removeAllRanges()); await page.mouse.click(5, 5); await settle(page, 350);
  // A different phrase than the one just mirrored: a press inside an existing selection starts a text drag, not a new selection.
  const rawText = 'for scrolling checks';
  // On a phone the Raw pane is read-only and its text is selected with the browser's own handles (a native
  // selection change, not a mouse drag), so the gate does the same: set the native selection over the phrase.
  const rawPicked = await page.evaluate((probe) => {
    const root = document.querySelector('.cm-content');
    const frame = root.closest('.source-pane').getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = /** @type {Text} */ (node).data.indexOf(probe);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + probe.length);
      const box = range.getBoundingClientRect();
      if (box.top < frame.top || box.bottom > frame.bottom) continue;
      getSelection().setBaseAndExtent(node, at, node, at + probe.length);
      return true;
    }
    return false;
  }, rawText);
  await page.waitForFunction((text) => { const highlight = CSS.highlights?.get('markdown-source-selection'); return highlight && [...highlight].map((range) => range.toString()).join('') === text; }, rawText, { timeout: 3000 }).catch(() => undefined);
  const painted = await renderedMirror(page);
  verify(`${tag}: selecting text in the Raw pane paints exactly that text in the rendered pane`, rawPicked && painted === rawText, JSON.stringify({ rawPicked, painted }));
  await page.mouse.click(5, 5); await settle(page, 300);
  await page.evaluate(() => { document.querySelector('.rendered-pane').scrollTop = 0; });
  await settle(page, 400);
}

async function testViewport(browser, origin, size) {
  const [width, height] = size;
  const tag = `${width}x${height}`;
  const page = await openDocument(browser, origin, size, '?docs=3&recents');
  check(`${tag}: layout viewport equals the emulated viewport`, (await pageMetrics(page)).innerWidth === width && (await pageMetrics(page)).innerHeight === height);

  // Edit mode (the app starts in editing): another area owns the bar, we only guard the footprint.
  const editArea = await rectOf(page, '.document-area');
  const editMin = width >= 1173 ? 0.6 : width >= 852 ? 0.5 : 0.45;
  verify(`${tag}: document area share in edit mode >= ${editMin}`, editArea.height / height >= editMin, (editArea.height / height).toFixed(3));
  const editTargets = await undersizedControls(page, ['.ribbon', '.edit-bar', '.mobile-edit-bar'], 44);
  verify(`${tag}: editing bar controls are >= 44px`, editTargets.offenders.length === 0, JSON.stringify(editTargets));
  await shot(page, `${tag}-edit`);
  await setRead(page);
  const readArea = await rectOf(page, '.document-area');
  const readMin = width >= 1173 ? 0.7 : width >= 852 ? 0.6 : 0.5;
  verify(`${tag}: document area share in read mode >= ${readMin}`, readArea.height / height >= readMin, (readArea.height / height).toFixed(3));
  await shot(page, `${tag}-render`);

  await runDocumentShell({ page, tag, orientation: 'landscape', width, height, count: 3, check: verify, shot });

  // --- view toggle & Split -----------------------------------------------------------
  await setView(page, 'source', 400);
  // The editor chunk loads lazily; wait for it instead of sampling once (slow CI and busy machines).
  const editorShown = await page.locator('.source-pane:not(.source-hidden) .cm-content').waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false);
  verify(`${tag}: Raw shows the editor`, editorShown);
  await shot(page, `${tag}-source`);
  await setView(page, 'split', 500);
  const split = await page.evaluate(() => {
    const views = document.querySelector('.document-views');
    const rendered = document.querySelector('.rendered-pane');
    const source = document.querySelector('.source-pane');
    const box = (element) => element.getBoundingClientRect().toJSON();
    return { isSplit: views.classList.contains('split'), rendered: box(rendered), source: box(source), renderedOverflow: getComputedStyle(rendered).overflowY, sourceOverflow: getComputedStyle(source).overflowY };
  });
  verify(`${tag}: Split shows two panes side by side`, split.isSplit && split.rendered.right <= split.source.left + 1 && near(split.rendered.top, split.source.top), JSON.stringify(split));
  verify(`${tag}: Split panes are equal width`, near(split.rendered.width, split.source.width, 2), `${split.rendered.width} vs ${split.source.width}`);
  verify(`${tag}: Split panes are separate scroll regions`, split.renderedOverflow === 'auto' && (split.sourceOverflow === 'auto' || split.sourceOverflow === 'hidden'), `${split.renderedOverflow}/${split.sourceOverflow}`);
  await settle(page, 900); // let the initial alignment that follows entering Split finish
  await runSplitLinking(page, tag);
  verify(`${tag}: no horizontal overflow in Split`, (await pageMetrics(page)).scrollWidth <= width);
  await shot(page, `${tag}-split`);
  await setView(page, 'rendered', 400);

  // --- dialogs ------------------------------------------------------------------------------
  await page.getByRole('button', { name: /Search or command/ }).tap(); await page.locator('.palette').waitFor(); await settle(page, 350);
  const palette = await rectOf(page, '.palette');
  verify(`${tag}: command palette fits the viewport`, palette.left >= 0 && palette.right <= width && palette.top >= 0 && palette.bottom <= height + 0.5, JSON.stringify(palette));
  await shot(page, `${tag}-palette`);
  await page.keyboard.press('Escape'); await settle(page, 250);
  verify(`${tag}: no uncaught page errors`, page.errors.length === 0, page.errors.join('; '));
  await page.context().close();
}

async function testQuietStatus(browser, origin) {
  const tag = '852x393 quiet status';
  const page = await openDocument(browser, origin, [852, 393], '?docs=2');
  await page.waitForFunction(() => document.querySelector('.bottom-bar')?.classList.contains('quiet'), null, { timeout: 12000 });
  const quiet = await page.evaluate(() => {
    const message = document.querySelector('.status-message');
    const rect = message.getBoundingClientRect();
    return { w: rect.width, h: rect.height, live: message.getAttribute('aria-live'), shown: [...document.querySelectorAll('.status-live, .status-version, .status-meta')].some((element) => element.getClientRects().length > 0) };
  });
  verify(`${tag}: nothing at all is visible when idle (no bottom chrome)`, quiet.w <= 1 && quiet.h <= 1 && !quiet.shown, JSON.stringify(quiet));
  verify(`${tag}: the idle status keeps its live region`, quiet.live === 'polite');
  await page.context().close();
}

async function testWelcome(browser, origin, size) {
  const [width, height] = size;
  const tag = `${width}x${height} welcome`;
  const page = await newPage(browser, origin, size, '?welcome&recents');
  await page.locator('.welcome').waitFor();
  await settle(page, 300);
  await runWelcomeShell({ page, tag, orientation: 'landscape', width, height, check: verify, shot });
  const info = await page.evaluate(() => ({ hints: getComputedStyle(document.querySelector('.welcome-hints') ?? document.body).display, kbd: [...document.querySelectorAll('.welcome kbd, .command-trigger kbd')].some((element) => element.getClientRects().length > 0) }));
  verify(`${tag}: no desktop keyboard hints`, !info.kbd, JSON.stringify(info));
  const welcomeTargets = await undersizedControls(page, ['.welcome'], 44);
  verify(`${tag}: welcome controls are >= 44px`, welcomeTargets.offenders.length === 0, JSON.stringify(welcomeTargets));
  await shot(page, `${width}x${height}-welcome`);
  verify(`${tag}: no uncaught page errors`, page.errors.length === 0, page.errors.join('; '));
  await page.context().close();
}

async function testInsets(browser, origin) {
  const size = [852, 393];
  const tag = 'simulated insets 48/48/20';
  const page = await openDocument(browser, origin, size, '?docs=2&recents');
  // Opening the second fixture document closes any drawer by design: let it commit first.
  await page.waitForFunction(() => document.querySelector('.app-bar-badge')?.textContent?.trim() === '2');
  await settle(page, 400);
  // env(safe-area-inset-*) is 0 in desktop Chromium; emulate a cutout + gesture bar.
  await page.addStyleTag({ content: ":root[data-layout='short'] { --safe-left: 48px; --safe-right: 48px; --safe-bottom: 20px; --safe-top: 0px; }" });
  await settle(page, 200);
  const edges = await page.evaluate(() => {
    const out = {};
    for (const selector of ['.app-toolbar', '.workspace-grid', '.bottom-bar']) {
      const rect = document.querySelector(selector).getBoundingClientRect();
      out[selector] = { left: rect.left, right: rect.right, bottom: rect.bottom };
    }
    return out;
  });
  for (const [selector, rect] of Object.entries(edges)) {
    verify(`${tag}: ${selector} stays inside the left/right insets`, rect.left >= 47.5 && rect.right <= size[0] - 47.5, JSON.stringify(rect));
  }
  verify(`${tag}: the page clears the gesture bar`, edges['.workspace-grid'].bottom <= size[1] - 19.5, JSON.stringify(edges['.workspace-grid']));
  await setRead(page);
  await openFilesDrawer(page);
  const drawer = await page.evaluate(() => {
    const sidebar = document.querySelector('.left-sidebar').getBoundingClientRect();
    const content = document.querySelector('.left-sidebar .sidebar-tabs').getBoundingClientRect();
    return { left: sidebar.left, contentLeft: content.left, bottom: sidebar.bottom };
  });
  verify(`${tag}: the Files drawer content starts inside the cutout inset`, drawer.contentLeft >= 47.5, JSON.stringify(drawer));
  await page.keyboard.press('Escape'); await settle(page, 350);
  await openMenu(page);
  const sheet = await rectOf(page, 'dialog.app-menu-drawer .nav-sheet-row');
  verify(`${tag}: the app menu rows clear the cutout insets`, sheet.left >= 47.5 && sheet.right <= size[0] - 47.5, JSON.stringify(sheet));
  await page.keyboard.press('Escape');
  await page.context().close();
}

async function testRotation(browser, origin) {
  const landscape = { width: 1173, height: 527 };
  const portrait = { width: 527, height: 1173 };
  const page = await openDocument(browser, origin, [landscape.width, landscape.height], '?docs=2');
  const edited = 'Unsaved rotation edit.';
  // The review document is the first of two; make it the active one.
  await page.locator('button.app-bar-title').tap(); await settle(page, 400);
  await page.locator('dialog.bottom-sheet .document-switcher-list .nav-sheet-row').first().tap(); await settle(page, 500);
  await page.locator('.markdown-view p').first().waitFor();
  // A phone opens documents to the reader; editing starts from the app bar's Edit control.
  const edit = page.locator('.toolbar-edit');
  if ((await edit.getAttribute('aria-label'))?.startsWith('Edit')) { await edit.tap(); await settle(page, 400); }
  const paragraph = page.locator('.markdown-view p[data-visual-editable="true"]').first();
  await paragraph.click(); await paragraph.fill(edited);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur()); await settle(page, 400);
  await setView(page, 'split', 600);
  const snapshot = () => page.evaluate((text) => {
    const rendered = document.querySelector('.rendered-pane');
    const views = document.querySelector('.document-views');
    const visible = (element) => Boolean(element) && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const source = document.querySelector('.source-pane');
    return {
      layout: document.documentElement.dataset.layout,
      title: document.querySelector('.app-bar-name')?.textContent?.trim(),
      openDocuments: document.querySelector('.app-bar-badge')?.textContent?.trim(),
      dirty: Boolean(document.querySelector('.app-toolbar .dirty-dot')),
      renderedHasEdit: rendered?.textContent?.includes(text) ?? false,
      sourceHasEdit: document.querySelector('.cm-content')?.textContent?.includes(text) ?? false,
      isSplit: views.classList.contains('split'),
      visibleSurfaces: [visible(rendered) && 'rendered', visible(source) && !source.classList.contains('source-hidden') && 'source'].filter(Boolean),
      renderedScroll: rendered.scrollTop,
      tabStrip: document.querySelectorAll('.document-tabs-bar').length,
      bodyScrollWidth: document.documentElement.scrollWidth,
      innerWidth,
    };
  }, edited);
  const scrolled = await page.evaluate(async () => { const rendered = document.querySelector('.rendered-pane'); rendered.scrollTop = 220; await new Promise((resolve) => setTimeout(resolve, 150)); return rendered.scrollTop; });
  const before = await snapshot();
  verify('rotation: landscape starts in Split with both surfaces', before.layout === 'short' && before.isSplit && before.visibleSurfaces.length === 2, JSON.stringify(before));
  verify('rotation: unsaved edit and dirty state exist before rotating', before.renderedHasEdit && before.sourceHasEdit && before.dirty, JSON.stringify(before));
  verify('rotation: rendered pane was scrolled before rotating', scrolled > 100, String(scrolled));
  await shot(page, 'rotation-1-landscape');

  await page.setViewportSize(portrait); await settle(page, 700);
  const upright = await snapshot();
  await shot(page, 'rotation-2-portrait');
  verify('rotation: portrait is the compact layout', upright.layout === 'compact', upright.layout);
  verify('rotation: portrait shows exactly one surface and offers no Split', upright.visibleSurfaces.length === 1 && !upright.isSplit && !(await splitOffered(page)), JSON.stringify(upright));
  verify('rotation: the document and the open-document count survive portrait', upright.title === before.title && upright.openDocuments === before.openDocuments && upright.tabStrip === 0, JSON.stringify(upright));
  verify('rotation: unsaved edit and dirty state survive portrait', upright.dirty && upright.renderedHasEdit && upright.sourceHasEdit, JSON.stringify(upright));
  verify('rotation: portrait has no horizontal overflow', upright.bodyScrollWidth <= upright.innerWidth, JSON.stringify(upright));
  // A drawer open across a rotation does not leave the shell stuck.
  await openFilesDrawer(page, 400);
  await page.setViewportSize(landscape); await settle(page, 700);
  const back = await snapshot();
  await shot(page, 'rotation-3-landscape-again');
  verify('rotation: back in landscape the layout is short', back.layout === 'short', back.layout);
  // The Files drawer that was open across the rotation covers the app bar in landscape: Escape closes it.
  await page.keyboard.press('Escape'); await settle(page, 400);
  verify('rotation: a drawer left open across the rotation closes with Escape', (await page.locator('.workspace-grid:not(.left-collapsed)').count()) === 0);
  verify('rotation: the remembered Split returns with both surfaces', back.isSplit && (await splitOffered(page)) && back.visibleSurfaces.length === 2, JSON.stringify(back));
  verify('rotation: document and unsaved edit survive the round trip', back.title === before.title && back.dirty && back.renderedHasEdit && back.sourceHasEdit && back.openDocuments === before.openDocuments, JSON.stringify(back));
  verify('rotation: no horizontal overflow after the round trip', back.bodyScrollWidth <= back.innerWidth);
  verify('rotation: no uncaught page errors', page.errors.length === 0, page.errors.join('; '));
  verify('rotation: rendered scroll position survives the round trip (anchored to the same block, within 80px)', near(back.renderedScroll, scrolled, 80), `${back.renderedScroll} vs ${scrolled}`);
  await page.context().close();
}

async function testDesktop(browser, origin) {
  for (const [width, height, label] of [[1280, 800, 'desktop 1280x800'], [1100, 560, 'short desktop window 1100x560']]) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(`${origin}${FIXTURE}`);
    await page.locator('.markdown-view p').first().waitFor();
    // Documents open in the reader on every layout; the desktop ribbon belongs to editing, so enter it explicitly.
    await page.locator('.toolbar-edit').click();
    await page.locator('.ribbon').waitFor();
    const computed = await page.evaluate(() => {
      const style = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
      const grid = document.querySelector('.workspace-grid');
      return {
        layout: document.documentElement.dataset.layout,
        coarse: matchMedia('(pointer: coarse)').matches,
        htmlMinWidth: getComputedStyle(document.documentElement).minWidth,
        bodyMinWidth: getComputedStyle(document.body).minWidth,
        toolbar: document.querySelector('.app-toolbar').getBoundingClientRect().height,
        tabs: document.querySelector('.document-tabs-bar')?.getBoundingClientRect().height ?? 0,
        bottom: document.querySelector('.bottom-bar').getBoundingClientRect().height,
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        sidebarPosition: style('.left-sidebar', 'position'),
        ribbonDirection: style('.ribbon', 'flexDirection'),
        kbdDisplay: style('.command-trigger kbd', 'display'),
        scrimCount: document.querySelectorAll('.drawer-scrim').length,
        restoreChips: [...document.querySelectorAll('.sidebar-restore')].map((chip) => getComputedStyle(chip).position),
        phoneToolbar: document.querySelectorAll('.phone-toolbar, .app-bar-title, .nav-sheet-row').length,
        names: ['Go back', 'Go forward', 'Open settings'].map((name) => [...document.querySelectorAll('.app-toolbar button')].filter((button) => button.getAttribute('aria-label') === name).length),
        toolbarEdit: document.querySelector('.toolbar-edit')?.textContent?.trim(),
        toolbarGrid: getComputedStyle(document.querySelector('.app-toolbar')).paddingLeft,
        statusVersion: getComputedStyle(document.querySelector('.status-version')).display,
        barQuiet: document.querySelector('.bottom-bar').classList.contains('quiet') && getComputedStyle(document.querySelector('.status-message')).position === 'absolute',
      };
    });
    verify(`${label}: layout is regular`, computed.layout === 'regular' && computed.coarse === false, JSON.stringify(computed));
    verify(`${label}: no phone shell markup (app bar, switcher, sheet rows)`, computed.phoneToolbar === 0 && computed.names.join() === '1,1,1', JSON.stringify(computed));
    if (width === 1280) {
      verify(`${label}: html/body min-width stays 860px`, computed.htmlMinWidth === '860px' && computed.bodyMinWidth === '860px', JSON.stringify(computed));
      verify(`${label}: toolbar 44px, tabs 36px, bottom bar 30px`, computed.toolbar === 44 && computed.tabs === 36 && computed.bottom === 30, JSON.stringify(computed));
      verify(`${label}: toolbar keeps its 12px padding and the text Read/Edit button`, computed.toolbarGrid === '12px' && /^(Read|Edit)$/.test(computed.toolbarEdit ?? ''), JSON.stringify(computed));
      verify(`${label}: three-track workspace grid, sidebars in the grid`, computed.columns === 3 && computed.sidebarPosition !== 'absolute', JSON.stringify(computed));
      // The desktop ribbon is now ONE slim toolbar row (it used to be tab strip over a body).
      verify(`${label}: ribbon is the desktop single toolbar row`, computed.ribbonDirection === 'row', JSON.stringify(computed));
      verify(`${label}: restore chips are floating (absolute)`, computed.restoreChips.every((position) => position === 'absolute'), JSON.stringify(computed));
      verify(`${label}: no drawer scrim, command hint kept, status details kept`, computed.scrimCount === 0 && computed.kbdDisplay !== 'none' && computed.statusVersion !== 'none' && !computed.barQuiet, JSON.stringify(computed));
    } else {
      verify(`${label}: stays the desktop shell`, computed.toolbar === 44 && computed.columns === 3 && computed.ribbonDirection === 'row', JSON.stringify(computed));
    }
    verify(`${label}: no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(page, `desktop-${width}x${height}`);
    await context.close();
  }
}

auditStylesheetScope();
auditShellStylesheet(verify);
await withViteChromium(async ({ browser, origin }) => {
  for (const size of VIEWPORTS) {
    process.stdout.write(`viewport ${size.join('x')}…\n`);
    await testViewport(browser, origin, size);
  }
  for (const size of [[640, 360], [852, 393], [1173, 527]]) await testWelcome(browser, origin, size);
  await testQuietStatus(browser, origin);
  await testInsets(browser, origin);
  await testRotation(browser, origin);
  await testDesktop(browser, origin);
});

const all = checks.failures;
if (all.length) {
  console.error(`\nMobile landscape: ${all.length} FAILED, ${checks.passed} passed`);
  for (const failure of all) console.error(`  ✗ ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`\nMobile landscape: ${checks.passed} assertions passed (5 viewports, welcome, quiet status, insets, rotation round trip, desktop untouched; simulated IPC)`);
}
