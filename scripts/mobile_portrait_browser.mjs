#!/usr/bin/env node
// ./scripts/mobile_portrait_browser.mjs
/**
 * Portrait phone gate (<html data-layout="compact">): runs the real application
 * UI with simulated IPC (scripts/fixtures/mobile-portrait-fixture.*) in touch
 * Chromium at several phone viewports and asserts the shell contract:
 * 56px app bar (hamburger, title that opens the document switcher, search,
 * Rendered/Raw toggle, edit toggle), no tab strip, restore chips or bottom bar,
 * the app menu drawer (with Files inside it), full-screen reader, Files/Inspect
 * drawers, system Back, no horizontal overflow,
 * 44px touch targets, and an untouched desktop shell. Document content, the
 * editing bar and the welcome screen belong to other areas: only overflow and
 * touch-target checks run for them (plus the content containment guards).
 *
 *   node scripts/mobile_portrait_browser.mjs
 *   PORTRAIT_SHOTS=<dir>     also write one PNG per state and viewport
 *   PORTRAIT_EMULATION=touch use a touch context WITHOUT Chromium's mobile
 *                            viewport emulation (isMobile: false). The default
 *                            is isMobile: true, like a real phone.
 *
 *   PORTRAIT_SIMULATE_WIDTH_FIX=1
 *                            make window.innerWidth report documentElement.clientWidth
 *                            (what layout-policy would read if it ignored the min-width
 *                            driven viewport expansion of mobile emulation), to check the
 *                            rest of the shell independently of that policy question.
 *
 * Not verifiable here: env(safe-area-inset-*) is always 0 in desktop Chromium,
 * and the real keyboard/IME and the real system Back gesture need a device.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withViteChromium } from './lib/browser.mjs';
import { auditShellStylesheet, openFilesDrawer, runDocumentShell, runWelcomeShell } from './lib/mobile-shell-gate.mjs';

const FIXTURE = '/scripts/fixtures/mobile-portrait-fixture.html';
const PHONES = [
  [360, 640],
  [393, 852],
  [412, 915],
  [527, 1173], // Pixel 10 Pro XL
  [599, 900], // widest compact viewport
];
const TOUCH = 44;
const shotsDir = process.env.PORTRAIT_SHOTS;
const emulateMobile = (process.env.PORTRAIT_EMULATION ?? 'mobile') !== 'touch';
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const failures = [];
let assertions = 0;
function check(scope, name, condition, detail = '') {
  assertions += 1;
  if (!condition) failures.push(`[${scope}] ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Run inside the page: describe every visible interactive control under `roots`. */
function measureControls({ roots, min }) {
  const shown = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility === 'visible' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
  };
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24);
    return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}${el.id ? `#${el.id}` : ''} "${text}"`;
  };
  const offenders = [];
  let count = 0;
  for (const root of roots) {
    for (const host of document.querySelectorAll(root)) {
      if (!shown(host)) continue;
      const controls = host.matches('button, [role=tab], input:not([type=checkbox]), select, a[href]') ? [host] : [];
      for (const el of [...controls, ...host.querySelectorAll('button, [role=tab], input:not([type=checkbox]), select, a[href]')]) {
        if (!shown(el) || el.classList.contains('drawer-scrim')) continue;
        count += 1;
        const rect = el.getBoundingClientRect();
        if (rect.width < min - 0.5 || rect.height < min - 0.5) offenders.push(`${label(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
      }
    }
  }
  return { count, offenders };
}

const snapshot = () => {
  const shown = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility === 'visible' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
  };
  const rect = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const doc = document.documentElement;
  return {
    layout: doc.dataset.layout,
    innerWidth,
    innerHeight,
    scrollWidth: doc.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    shellScrollWidth: Math.max(0, ...[...document.querySelectorAll('.app-shell > *, .workspace-grid > *')].filter((element) => getComputedStyle(element).visibility === 'visible' && element.getClientRects().length > 0).map((element) => element.getBoundingClientRect().right)),
    renderedShown: shown(document.querySelector('.rendered-pane')),
    sourceShown: shown(document.querySelector('.source-pane')) && !document.querySelector('.source-pane')?.classList.contains('source-hidden'),
    splitTab: [...document.querySelectorAll('[role=tab]')].some((tab) => /^split$/i.test((tab.getAttribute('aria-label') ?? tab.textContent ?? '').trim())),
    leftOpen: shown(document.querySelector('.left-sidebar')),
    rightOpen: shown(document.querySelector('.right-sidebar')),
    leftVisibility: getComputedStyle(document.querySelector('.left-sidebar')).visibility,
    rightVisibility: getComputedStyle(document.querySelector('.right-sidebar')).visibility,
    scrim: shown(document.querySelector('.drawer-scrim')),
    versionShown: shown(document.querySelector('.status-version')),
    metaShown: [...document.querySelectorAll('.status-meta')].some(shown),
    hintsShown: shown(document.querySelector('.welcome-hints')),
    kbdShown: shown(document.querySelector('.command-trigger kbd')),
    toolbar: rect('.app-toolbar'),
    tabsBar: rect('.document-tabs-bar'),
    grid: rect('.workspace-grid'),
    documentArea: rect('.document-area'),
    bottom: rect('.bottom-bar'),
    leftChip: rect('.left-restore'),
    rightChip: rect('.right-restore'),
    leftChipShown: shown(document.querySelector('.left-restore')),
    rightChipShown: shown(document.querySelector('.right-restore')),
    leftDrawer: rect('.left-sidebar'),
    rightDrawer: rect('.right-sidebar'),
    editLabel: document.querySelector('.toolbar-edit')?.getAttribute('aria-label') ?? '',
  };
};

async function openApp(browser, origin, viewport, query) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2.6,
    hasTouch: true,
    isMobile: emulateMobile,
  });
  const page = await context.newPage();
  if (process.env.PORTRAIT_SIMULATE_WIDTH_FIX === '1') {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => document.documentElement.clientWidth });
    });
  }
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${FIXTURE}?${query}`);
  await page.locator('.app-shell').waitFor();
  await page.locator(query.includes('welcome') ? '.welcome' : '.markdown-view p').first().waitFor();
  await page.waitForTimeout(250);
  return { page, context, errors };
}

async function readMode(page) {
  if ((await page.locator('.toolbar-edit').getAttribute('aria-label'))?.startsWith('Read')) {
    await page.locator('.toolbar-edit').tap();
    await page.waitForFunction(() => document.querySelector('.toolbar-edit')?.getAttribute('aria-label')?.startsWith('Edit'));
  }
}

async function shot(page, label, name) {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${label}-${name}.png`) });
}

function noOverflow(scope, s, what) {
  check(scope, `no horizontal overflow (${what})`, s.scrollWidth <= s.innerWidth && s.bodyScrollWidth <= s.innerWidth && s.shellScrollWidth <= s.innerWidth, `scrollWidth=${s.scrollWidth} body=${s.bodyScrollWidth} shell=${s.shellScrollWidth} inner=${s.innerWidth}`);
}

function touchTargets(scope, result, what) {
  check(scope, `touch targets >= ${TOUCH}px (${what})`, result.offenders.length === 0, result.offenders.join('; '));
  check(scope, `touch-target audit measured controls (${what})`, result.count > 0);
}

async function closeDrawerWithScrim(page, side) {
  const width = await page.evaluate(() => innerWidth);
  // Tap the strip of scrim that the drawer does not cover.
  await page.touchscreen.tap(side === 'left' ? width - 6 : 6, 300);
  await page.waitForTimeout(260);
}

/** Make the first ("rich") document active through the switcher sheet. */
async function showRichDocument(page) {
  await page.locator('button.app-bar-title').tap();
  await page.waitForTimeout(400);
  await page.locator('dialog.bottom-sheet .document-switcher-list .nav-sheet-row').first().tap();
  await page.locator('.markdown-view table').waitFor();
  await page.waitForTimeout(300);
}

async function phoneRun(browser, origin, [width, height]) {
  const label = `${width}x${height}`;
  const viewport = { width, height };
  const orientation = 'portrait';

  // ---------------- Welcome ----------------
  {
    const scope = `${label} welcome`;
    const { page, context, errors } = await openApp(browser, origin, viewport, 'welcome=1&recent=3');
    let s = await page.evaluate(snapshot);
    check(scope, 'data-layout is compact', s.layout === 'compact', `got ${s.layout}; innerWidth=${s.innerWidth}`);
    if (s.layout !== 'compact') {
      await context.close();
      return;
    }
    check(scope, 'welcome keyboard hints hidden', !s.hintsShown);
    check(scope, 'command trigger shortcut hint hidden', !s.kbdShown);
    check(scope, 'no Split tab', !s.splitTab);
    check(scope, 'status bar hides version and counts', !s.versionShown && !s.metaShown);
    check(scope, 'both sidebars start collapsed (hidden)', s.leftVisibility === 'hidden' && s.rightVisibility === 'hidden');
    const verify = (name, condition, detail) => check(scope, name, condition, detail);
    await runWelcomeShell({ page, tag: scope, orientation, width, height, check: verify, shot: (p, name) => shot(p, label, name.replace(`${scope}-`, 'shell-welcome-')) });
    touchTargets(scope, await page.evaluate(measureControls, { roots: ['.welcome'], min: TOUCH }), 'welcome');
    check(scope, 'welcome pane scrolls on its own', await page.evaluate(() => getComputedStyle(document.querySelector('.welcome')).overflowY === 'auto'));
    await shot(page, label, 'welcome');

    // Workspace-less Files drawer: recent files only; search needs a workspace.
    await openFilesDrawer(page, 300);
    s = await page.evaluate(snapshot);
    check(scope, 'Menu → Files opens the left drawer', s.leftOpen && !s.rightOpen && s.scrim);
    check(scope, 'recent rows listed in the left drawer', (await page.locator('.recent-sidebar-item').count()) >= 3);
    check(scope, 'left drawer has a visible close control', await page.getByRole('button', { name: 'Collapse left sidebar' }).isVisible());
    await closeDrawerWithScrim(page, 'left');
    s = await page.evaluate(snapshot);
    check(scope, 'scrim tap closes the left drawer', !s.leftOpen && s.leftVisibility === 'hidden' && !s.scrim);
    check(scope, 'no page errors', errors.length === 0, errors.join('; '));
    await context.close();
  }

  // ---------------- Document ----------------
  {
    const scope = `${label} document`;
    const { page, context, errors } = await openApp(browser, origin, viewport, 'docs=3&workspace=1');
    await showRichDocument(page);
    await readMode(page);
    await page.waitForTimeout(250);
    let s = await page.evaluate(snapshot);
    check(scope, 'data-layout is compact', s.layout === 'compact', `got ${s.layout}`);
    if (s.layout !== 'compact') {
      await context.close();
      return;
    }
    noOverflow(scope, s, 'Rendered');
    check(scope, 'exactly one document surface (rendered)', s.renderedShown && !s.sourceShown, `rendered=${s.renderedShown} source=${s.sourceShown}`);
    check(scope, 'no Split tab', !s.splitTab);

    const content = await page.evaluate(() => {
      const table = document.querySelector('.markdown-view table');
      const pre = document.querySelector('.markdown-view pre');
      const img = document.querySelector('.markdown-view img');
      const scroller = document.querySelector('.document-views');
      return {
        tableRight: table.getBoundingClientRect().right,
        tableScrolls: table.scrollWidth > table.clientWidth + 1,
        tableOverflow: getComputedStyle(table).overflowX,
        preRight: pre.getBoundingClientRect().right,
        preScrolls: pre.scrollWidth > pre.clientWidth + 1,
        imgRight: img?.getBoundingClientRect().right ?? 0,
        scrollerOwnsScroll: ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY),
        shellOverflow: getComputedStyle(document.querySelector('.app-shell')).overflow,
      };
    });
    check(scope, 'table stays within the viewport and scrolls inside itself', content.tableRight <= s.innerWidth + 0.5 && content.tableScrolls && content.tableOverflow === 'auto', JSON.stringify(content));
    check(scope, 'code block stays within the viewport and scrolls inside itself', content.preRight <= s.innerWidth + 0.5 && content.preScrolls, JSON.stringify(content));
    check(scope, 'wide image is constrained to the page', content.imgRight <= s.innerWidth + 0.5, `${content.imgRight}`);
    check(scope, 'the document pane owns the scroll; the shell stays fixed', content.scrollerOwnsScroll && content.shellOverflow === 'hidden');
    check(scope, 'document header controls are >= 44px', (await page.evaluate(measureControls, { roots: ['.document-header', '.preview-retry'], min: TOUCH })).offenders.length === 0);
    await shot(page, label, 'render');
    // Scroll the document: the shell must not move.
    const scrolled = await page.evaluate(async () => {
      const scroller = document.querySelector('.document-views');
      scroller.scrollTop = 200;
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { top: document.querySelector('.app-toolbar').getBoundingClientRect().top, docScroll: document.documentElement.scrollTop, bodyScroll: document.body.scrollTop };
    });
    check(scope, 'scrolling the document leaves the app bar fixed', scrolled.top === s.toolbar.top && scrolled.docScroll === 0 && scrolled.bodyScroll === 0, JSON.stringify(scrolled));

    // ---- Left drawer with a workspace ----
    await openFilesDrawer(page, 300);
    await page.getByRole('tab', { name: 'Files' }).tap();
    await page.waitForTimeout(200);
    s = await page.evaluate(snapshot);
    noOverflow(scope, s, 'left drawer (files)');
    check(scope, 'file tree rendered', (await page.locator('.tree-row').count()) >= 3);
    touchTargets(scope, await page.evaluate(measureControls, { roots: ['.left-sidebar'], min: TOUCH }), 'left drawer (files)');
    await shot(page, label, 'drawer-left-files');
    await page.getByRole('tab', { name: 'Search' }).tap();
    await page.locator('#workspace-search').fill('guide');
    await page.locator('.search-result').first().waitFor();
    check(scope, 'search input is 16px+ (no zoom on focus)', (await page.locator('#workspace-search').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16);
    touchTargets(scope, await page.evaluate(measureControls, { roots: ['.left-sidebar'], min: TOUCH }), 'left drawer (search results)');
    noOverflow(scope, await page.evaluate(snapshot), 'left drawer (search results)');
    await shot(page, label, 'drawer-left-search-results');
    await page.getByRole('tab', { name: 'Files' }).tap();
    await page.locator('.tree-row.file').first().tap();
    await page.waitForTimeout(500);
    s = await page.evaluate(snapshot);
    check(scope, 'choosing a document closes the drawer', !s.leftOpen && s.leftVisibility === 'hidden', `left=${s.leftOpen}`);

    // ---- Raw mode (the app bar toggle) ----
    await showRichDocument(page);
    await page.getByRole('button', { name: 'Switch to Raw view' }).tap();
    await page.locator('.cm-editor').waitFor();
    await page.waitForTimeout(300);
    s = await page.evaluate(snapshot);
    noOverflow(scope, s, 'Raw');
    check(scope, 'exactly one document surface (Raw)', s.sourceShown && !s.renderedShown, `rendered=${s.renderedShown} source=${s.sourceShown}`);
    const source = await page.evaluate(() => {
      const pane = document.querySelector('.source-pane').getBoundingClientRect();
      const editor = document.querySelector('.cm-editor').getBoundingClientRect();
      return { paneWidth: pane.width, editorWidth: editor.width, editorHeight: editor.height };
    });
    check(scope, 'CodeMirror fills the source pane width', Math.abs(source.editorWidth - source.paneWidth) < 2, JSON.stringify(source));
    check(scope, 'CodeMirror has usable height', source.editorHeight >= 150, JSON.stringify(source));
    const rawState = await page.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller');
      const content = document.querySelector('.cm-content');
      return {
        ribbon: Boolean(document.querySelector('.ribbon')),
        editable: content?.getAttribute('contenteditable'),
        scrollerBounded: scroller ? scroller.clientHeight <= document.querySelector('.cm-editor').getBoundingClientRect().height + 1 : false,
        hScroll: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : true,
        lineNumbers: getComputedStyle(document.querySelector('.cm-gutters')).display,
        activeLineBg: getComputedStyle(document.querySelector('.cm-activeLine') ?? document.body).backgroundColor,
      };
    });
    check(scope, 'Raw is a reading view: no formatting bar, source not editable, no line numbers, no sideways scroll', !rawState.ribbon && rawState.editable === 'false' && rawState.lineNumbers === 'none' && !rawState.hScroll && rawState.scrollerBounded, JSON.stringify(rawState));
    touchTargets(scope, await page.evaluate(measureControls, { roots: ['.app-toolbar', '.bottom-bar'], min: TOUCH }), 'Raw chrome');
    await shot(page, label, 'source');
    await page.getByRole('button', { name: 'Switch to Rendered view' }).tap();
    await page.waitForTimeout(250);
    s = await page.evaluate(snapshot);
    check(scope, 'switching back leaves exactly the rendered surface', s.renderedShown && !s.sourceShown);
    {
      const freed = await page.evaluate(() => ({ grid: document.querySelector('.workspace-grid').getBoundingClientRect().bottom, bottom: document.querySelector('.bottom-bar').getBoundingClientRect().height, inner: innerHeight }));
      check(scope, 'the freed bottom-bar row goes to the document (reclaimed 48px)', Math.abs(freed.grid - freed.inner) <= 1 && freed.bottom < 0.5, JSON.stringify(freed));
    }

    // ---- Shared shell contract (app bar, menu, switcher, drawers, back, bottom bar) ----
    const verify = (name, condition, detail) => check(scope, name, condition, detail);
    await runDocumentShell({ page, tag: scope, orientation, width, height, count: 4, check: verify, shot: (p, name) => shot(p, label, name.replace(`${scope}-`, 'shell-')) });
    check(scope, 'no page errors', errors.length === 0, errors.join('; '));
    await context.close();
  }

  // ---------------- Quiet status: no bottom chrome at all ----------------
  {
    const scope = `${label} idle`;
    const { page, context } = await openApp(browser, origin, viewport, 'docs=1&plain=1');
    await page.waitForFunction(() => document.querySelector('.bottom-bar')?.classList.contains('quiet'), null, { timeout: 12000 });
    const quiet = await page.evaluate(() => { const rect = document.querySelector('.status-message').getBoundingClientRect(); return { w: rect.width, h: rect.height, live: document.querySelector('.status-message').getAttribute('aria-live') }; });
    check(scope, 'idle status text is visually hidden but stays a live region', quiet.w <= 1 && quiet.h <= 1 && quiet.live === 'polite', JSON.stringify(quiet));
    const toggle = await page.evaluate(() => { const rect = document.querySelector('.toolbar-view').getBoundingClientRect(); return { w: rect.width, h: rect.height }; });
    check(scope, 'the app bar view toggle is a 48px target', toggle.w >= 47.5 && toggle.h >= 47.5, JSON.stringify(toggle));
    await context.close();
  }

  // ---------------- Document + editing (editing bar width) ----------------
  {
    const scope = `${label} editing`;
    const { page, context } = await openApp(browser, origin, viewport, 'docs=1&plain=1');
    if ((await page.locator('.toolbar-edit').getAttribute('aria-label'))?.startsWith('Edit')) {
      await page.locator('.toolbar-edit').tap();
      await page.waitForTimeout(400);
    }
    const s = await page.evaluate(snapshot);
    noOverflow(scope, s, 'visual editing with the editing bar');
    touchTargets(scope, await page.evaluate(measureControls, { roots: ['.app-toolbar', '.bottom-bar'], min: TOUCH }), 'editing chrome');
    check(scope, 'edit toggle reads "Done" state through its accessible name', (await page.locator('.toolbar-edit').getAttribute('aria-label')).startsWith('Read'));
    await shot(page, label, 'editing');
    await context.close();
  }
}

async function desktopRun(browser, origin) {
  const scope = 'desktop 1280x800';
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(`${origin}${FIXTURE}?docs=2&recent=2`);
  await page.locator('.markdown-view p').first().waitFor();
  await page.waitForTimeout(300);
  const d = await page.evaluate(() => {
    const css = (selector, props) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el);
      return Object.fromEntries(props.map((prop) => [prop, style.getPropertyValue(prop)]));
    };
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null;
    return {
      layout: document.documentElement.dataset.layout,
      html: css('html', ['min-width']),
      body: css('body', ['min-width']),
      toolbar: css('.app-toolbar', ['height', 'padding-left']),
      grid: css('.workspace-grid', ['grid-template-columns', 'padding-top', 'grid-template-rows']),
      tabs: css('.document-tabs-bar', ['height']),
      tab: css('.document-tab', ['min-width', 'max-width']),
      tabsBarScroll: css('.tabs-bar', ['overflow-x']),
      newTab: css('.tabs-bar > .new-tab', ['position', 'width']),
      trigger: css('.command-trigger', ['width', 'height']),
      kbd: css('.command-trigger kbd', ['display']),
      label: css('.command-trigger .command-label', ['position']),
      breadcrumb: css('.breadcrumb', ['min-width']),
      crumbRoot: css('.crumb-root', ['display']),
      edit: css('.toolbar-edit', ['min-width', 'height']),
      icon: css('.icon-button', ['width', 'height']),
      bottom: css('.bottom-bar', ['height']),
      switcher: css('.view-switcher button', ['min-width', 'font-size']),
      statusVersion: css('.status-version', ['display']),
      statusMeta: css('.status-meta', ['display']),
      leftChip: css('.sidebar-restore', ['position', 'height']),
      phoneMarkup: document.querySelectorAll('.phone-toolbar, .app-bar-title, .app-bar-button').length,
      workspaceHeight: rect('.workspace-grid')?.height,
      hasDoc: !!document.querySelector('.markdown-view'),
      splitTab: [...document.querySelectorAll('[role=tab]')].some((tab) => /^split$/i.test((tab.textContent ?? '').trim())),
    };
  });
  check(scope, 'layout is regular', d.layout === 'regular', `${d.layout}`);
  check(scope, 'html/body min-width stays 860px', d.html['min-width'] === '860px' && d.body['min-width'] === '860px', JSON.stringify([d.html, d.body]));
  check(scope, 'toolbar is 44px tall with 12px padding', d.toolbar.height === '44px' && d.toolbar['padding-left'] === '12px', JSON.stringify(d.toolbar));
  check(scope, 'no phone app bar markup', d.phoneMarkup === 0);
  check(scope, 'document tab bar is 36px', d.tabs.height === '36px', JSON.stringify(d.tabs));
  check(scope, 'tab keeps desktop 130-220px width', d.tab['min-width'] === '130px' && d.tab['max-width'] === '220px', JSON.stringify(d.tab));
  check(scope, 'new-tab button is not sticky', d.newTab.position === 'static' && d.newTab.width === '28px', JSON.stringify(d.newTab));
  check(scope, 'tab strip keeps its desktop overflow', d.tabsBarScroll['overflow-x'] === 'auto');
  check(scope, 'workspace grid has no phone padding', d.grid['padding-top'] === '0px', JSON.stringify(d.grid));
  check(scope, 'grid keeps three desktop columns', d.grid['grid-template-columns'].split(' ').length === 3, d.grid['grid-template-columns']);
  check(scope, 'command trigger is the 320px, 28px-tall search field with shortcut hint', d.trigger.width === '320px' && d.trigger.height === '28px' && d.kbd.display !== 'none', JSON.stringify([d.trigger, d.kbd]));
  check(scope, 'command label is not visually hidden', d.label.position !== 'absolute', JSON.stringify(d.label));
  check(scope, 'breadcrumb keeps desktop min-width 170px and root crumb', d.breadcrumb['min-width'] === '170px' && d.crumbRoot.display !== 'none');
  check(scope, 'icon buttons are 28px', d.icon.width === '28px' && d.icon.height === '28px', JSON.stringify(d.icon));
  check(scope, 'bottom bar is 30px with status details', d.bottom.height === '30px' && d.statusVersion.display !== 'none' && d.statusMeta.display !== 'none', JSON.stringify([d.bottom, d.statusVersion, d.statusMeta]));
  check(scope, 'view switcher keeps desktop sizing and the Split tab', d.switcher['font-size'] === '12px' && d.splitTab, JSON.stringify(d.switcher));
  check(scope, 'desktop view tabs read Rendered | Raw | Split', (await page.locator('.view-switcher [role=tab]').allTextContents()).map((text) => text.trim()).join('|') === 'Rendered|Raw|Split');
  check(scope, 'desktop shell does not overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot(page, 'desktop-1280x800', 'document');
  await context.close();

  // Welcome state: restore chips keep their floating desktop form.
  const welcomeContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const welcome = await welcomeContext.newPage();
  await welcome.goto(`${origin}${FIXTURE}?welcome=1`);
  await welcome.locator('.welcome').waitFor();
  const chip = await welcome.evaluate(() => {
    const el = document.querySelector('.left-restore');
    const style = getComputedStyle(el);
    return { position: style.position, height: style.height, top: style.top, hints: getComputedStyle(document.querySelector('.welcome-hints')).display };
  });
  check(scope, 'welcome: restore handle stays a floating (absolute) edge tab of at least 44px', chip.position === 'absolute' && parseFloat(chip.height) >= 44, JSON.stringify(chip));
  check(scope, 'welcome: keyboard hints still shown on desktop', chip.hints !== 'none');
  await shot(welcome, 'desktop-1280x800', 'welcome');
  await welcomeContext.close();
}

auditShellStylesheet((name, condition, detail) => check('stylesheet', name, condition, detail));
await withViteChromium(async ({ browser, origin }) => {
  console.log(`Portrait gate: ${emulateMobile ? 'isMobile touch emulation' : 'touch emulation (isMobile off)'}`);
  for (const phone of PHONES) {
    const before = failures.length;
    await phoneRun(browser, origin, /** @type {[number, number]} */ (phone));
    console.log(`  ${phone.join('x')}: ${failures.length === before ? 'ok' : `${failures.length - before} failure(s)`}`);
  }
  await desktopRun(browser, origin);
});

if (failures.length) {
  console.error(`\n${failures.length} portrait-phone assertion(s) failed (${assertions} checked):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`Portrait phone layout: ${assertions} assertions passed across ${PHONES.length} viewports plus the 1280x800 desktop baseline (simulated IPC)`);
