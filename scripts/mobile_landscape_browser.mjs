#!/usr/bin/env node
/**
 * Phone-landscape layout gate (<html data-layout="short">), simulated IPC.
 *
 * Runs the real app (scripts/fixtures/mobile-landscape-fixture.*) in touch,
 * mobile-emulated Chromium at the landscape phone sizes and asserts the shell
 * contract: 48px app bar with a title that opens the document switcher, no tab
 * strip or restore chips, Menu sheet, Render | Source | Split bottom bar, full
 * height Files/Inspect drawers, system Back, plus Split, dialogs, simulated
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
import { auditShellStylesheet, makeChecks, near, pageMetrics, rectOf, runDocumentShell, runWelcomeShell, settle, undersizedControls } from './lib/mobile-shell-gate.mjs';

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

  // --- view switcher & Split ---------------------------------------------------------
  await page.locator('#view-source-tab').tap(); await settle(page);
  verify(`${tag}: Source shows the editor`, await page.locator('.source-pane:not(.source-hidden) .cm-content').isVisible());
  await shot(page, `${tag}-source`);
  await page.locator('#view-split-tab').tap(); await settle(page, 500);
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
  await settle(page, 900); // let the pane scroll sync that follows entering Split finish
  const independent = await page.evaluate(async () => {
    const rendered = document.querySelector('.rendered-pane');
    const source = document.querySelector('.source-pane .cm-scroller');
    const sourceBefore = source?.scrollTop ?? -1;
    rendered.scrollTop = 160;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { renderedTop: rendered.scrollTop, sourceBefore, sourceTop: source?.scrollTop ?? -1 };
  });
  verify(`${tag}: scrolling the rendered pane does not scroll the source pane`, independent.renderedTop > 100 && independent.sourceTop === independent.sourceBefore, JSON.stringify(independent));
  verify(`${tag}: no horizontal overflow in Split`, (await pageMetrics(page)).scrollWidth <= width);
  await shot(page, `${tag}-split`);
  await page.locator('#view-rendered-tab').tap(); await settle(page);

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
  verify(`${tag}: nothing but the view switcher is visible when idle`, quiet.w <= 1 && quiet.h <= 1 && !quiet.shown, JSON.stringify(quiet));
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
  verify(`${tag}: bottom bar clears the gesture bar`, edges['.bottom-bar'].bottom <= size[1] - 19.5, JSON.stringify(edges['.bottom-bar']));
  await setRead(page);
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 450);
  const drawer = await page.evaluate(() => {
    const sidebar = document.querySelector('.left-sidebar').getBoundingClientRect();
    const content = document.querySelector('.left-sidebar .sidebar-tabs').getBoundingClientRect();
    return { left: sidebar.left, contentLeft: content.left, bottom: sidebar.bottom };
  });
  verify(`${tag}: the Files drawer content starts inside the cutout inset`, drawer.contentLeft >= 47.5, JSON.stringify(drawer));
  await page.keyboard.press('Escape'); await settle(page, 350);
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 450);
  const sheet = await rectOf(page, 'dialog.bottom-sheet');
  verify(`${tag}: the Menu sheet clears the cutout insets`, sheet.left >= 47.5 && sheet.right <= size[0] - 47.5, JSON.stringify(sheet));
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
  const paragraph = page.locator('.markdown-view p[data-visual-editable="true"]').first();
  await paragraph.click(); await paragraph.fill(edited);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur()); await settle(page, 400);
  await page.locator('#view-split-tab').tap(); await settle(page, 600);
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
      selectedView: document.querySelector('.view-switcher [aria-selected="true"]')?.textContent?.trim(),
      splitTabPresent: Boolean(document.querySelector('#view-split-tab')),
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
  verify('rotation: portrait shows exactly one surface and offers no Split', upright.visibleSurfaces.length === 1 && !upright.isSplit && !upright.splitTabPresent, JSON.stringify(upright));
  verify('rotation: the document and the open-document count survive portrait', upright.title === before.title && upright.openDocuments === before.openDocuments && upright.tabStrip === 0, JSON.stringify(upright));
  verify('rotation: unsaved edit and dirty state survive portrait', upright.dirty && upright.renderedHasEdit && upright.sourceHasEdit, JSON.stringify(upright));
  verify('rotation: portrait has no horizontal overflow', upright.bodyScrollWidth <= upright.innerWidth, JSON.stringify(upright));
  // A drawer open across a rotation does not leave the shell stuck.
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 400);
  await page.setViewportSize(landscape); await settle(page, 700);
  const back = await snapshot();
  await shot(page, 'rotation-3-landscape-again');
  verify('rotation: back in landscape the layout is short', back.layout === 'short', back.layout);
  verify('rotation: the remembered Split returns with both surfaces', back.isSplit && back.splitTabPresent && back.selectedView === 'Split' && back.visibleSurfaces.length === 2, JSON.stringify(back));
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
      verify(`${label}: toolbar 58px, tabs 42px, bottom bar 42px`, computed.toolbar === 58 && computed.tabs === 42 && computed.bottom === 42, JSON.stringify(computed));
      verify(`${label}: toolbar keeps its 16px padding and the text Read/Edit button`, computed.toolbarGrid === '16px' && /^(Read|Edit)$/.test(computed.toolbarEdit ?? ''), JSON.stringify(computed));
      verify(`${label}: three-track workspace grid, sidebars in the grid`, computed.columns === 3 && computed.sidebarPosition !== 'absolute', JSON.stringify(computed));
      verify(`${label}: ribbon is the desktop column`, computed.ribbonDirection === 'column', JSON.stringify(computed));
      verify(`${label}: restore chips are floating (absolute)`, computed.restoreChips.every((position) => position === 'absolute'), JSON.stringify(computed));
      verify(`${label}: no drawer scrim, command hint kept, status details kept`, computed.scrimCount === 0 && computed.kbdDisplay !== 'none' && computed.statusVersion !== 'none' && !computed.barQuiet, JSON.stringify(computed));
    } else {
      verify(`${label}: stays the desktop shell`, computed.toolbar === 58 && computed.columns === 3 && computed.ribbonDirection === 'column', JSON.stringify(computed));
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
