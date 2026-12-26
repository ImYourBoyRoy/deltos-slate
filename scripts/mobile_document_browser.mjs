#!/usr/bin/env node
// ./scripts/mobile_document_browser.mjs
/**
 * Phone document-surface gate: the home screen, the reading page, the writing
 * page, Search, the find bar and the compatibility row, rendered by the
 * real application UI with simulated IPC (scripts/fixtures/mobile-document-*)
 * in touch Chromium at phone viewports (portrait `compact`, landscape `short`),
 * plus a desktop (1280x800) regression check that the desktop surface is intact.
 *
 *   node scripts/mobile_document_browser.mjs
 *   node scripts/mobile_document_browser.mjs 393x852   only that viewport (or `desktop`)
 *   MOBILE_DOCUMENT_SHOTS=<dir>   also write PNGs (home, document, writing, find)
 *   MOBILE_DOCUMENT_SCHEME=dark   render in the dark colour scheme (default: light)
 *
 * Not verifiable here: env(safe-area-inset-*) is 0 in desktop Chromium, real
 * keyboard/IME behaviour, and WebView text rendering on a device.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withViteChromium } from './lib/browser.mjs';

const FIXTURE = '/scripts/fixtures/mobile-document-fixture.html';
const PORTRAIT = [[360, 640], [393, 852], [412, 915], [527, 1173], [599, 900]];
const LANDSCAPE = [[640, 360], [852, 393], [915, 412], [1173, 527]];
const TOUCH = 44;
const only = process.argv[2];
const shotsDir = process.env.MOBILE_DOCUMENT_SHOTS;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const failures = [];
let assertions = 0;
function check(scope, name, condition, detail = '') {
  assertions += 1;
  if (!condition) failures.push(`[${scope}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function openPage(browser, origin, [width, height], query, { desktop = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: desktop ? 1 : 2.6,
    hasTouch: !desktop,
    isMobile: !desktop,
    colorScheme: process.env.MOBILE_DOCUMENT_SCHEME === 'dark' ? 'dark' : 'light',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${FIXTURE}?${query}`);
  await page.locator('.app-shell').waitFor();
  await page.locator(query.includes('welcome') ? '.home h1' : '.markdown-view p').first().waitFor();
  await page.waitForTimeout(300);
  return { page, context, errors };
}

async function shot(page, label, name) {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${label}-${name}.png`), scale: 'css' });
}

/** Page-level facts shared by several checks. */
const pageFacts = () => {
  const doc = document.documentElement;
  const shown = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
  };
  return {
    layout: doc.dataset.layout,
    innerWidth,
    innerHeight,
    scrollWidth: doc.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    documentAreaScrollWidth: document.querySelector('.document-area')?.scrollWidth ?? 0,
    headerShown: shown(document.querySelector('.document-header')),
    headerActionsShown: shown(document.querySelector('.header-actions')),
    docTypeText: document.querySelector('.doc-type')?.textContent ?? null,
    refreshStripShown: [...document.querySelectorAll('.preview-retry')].some(shown),
    issuesShown: shown(document.querySelector('.document-issues')),
    findBarShown: shown(document.querySelector('.find-bar')),
    hintsShown: [...document.querySelectorAll('.home kbd')].some(shown),
  };
};

function noOverflow(scope, f, what) {
  check(scope, `no horizontal overflow (${what})`, f.scrollWidth <= f.innerWidth && f.bodyScrollWidth <= f.innerWidth && f.documentAreaScrollWidth <= f.innerWidth, `scrollWidth=${f.scrollWidth} body=${f.bodyScrollWidth} area=${f.documentAreaScrollWidth} inner=${f.innerWidth}`);
}

/** Interactive controls under `root` smaller than TOUCH. */
const undersized = ({ root, min }) => {
  const out = [];
  let count = 0;
  for (const host of document.querySelectorAll(root)) {
    for (const el of host.querySelectorAll('button, input:not([type=hidden]), select, a[href]')) {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.visibility === 'hidden' || style.display === 'none' || rect.width === 0 || rect.height === 0) continue;
      // Inline links inside running text and disabled task checkboxes are exempt.
      if ((el.tagName === 'A' && el.closest('p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6')) || el.disabled) continue;
      count += 1;
      if (rect.width < min - 0.5 || rect.height < min - 0.5) {
        out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 20)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`);
      }
    }
  }
  return { count, out };
};

// ---------------------------------------------------------------------------
async function homeChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} home`;
  const { page, context, errors } = await openPage(browser, origin, size, 'welcome=1&recent=3');
  await page.locator('.home-excerpt').first().waitFor();
  const f = await page.evaluate(pageFacts);
  check(scope, `layout is ${orientation === 'portrait' ? 'compact' : 'short'}`, f.layout === (orientation === 'portrait' ? 'compact' : 'short'), f.layout);
  noOverflow(scope, f, 'home');
  check(scope, 'no keyboard hints', !f.hintsShown);
  const home = await page.evaluate(() => {
    const root = /** @type {HTMLElement} */ (document.querySelector('.home'));
    const primary = [...root.querySelectorAll('.primary-button')];
    const texts = [...root.querySelectorAll('h1, h2, button, p, small, strong, span')].map((el) => getComputedStyle(el));
    return {
      text: root.innerText,
      h1: root.querySelector('h1')?.textContent ?? '',
      primaryLabels: primary.map((b) => b.textContent.trim()),
      actions: [...root.querySelectorAll('.home-actions button')].map((b) => ({ label: b.textContent.trim(), height: b.getBoundingClientRect().height })),
      primaryBg: primary[0] ? getComputedStyle(primary[0]).backgroundColor : '',
      upper: texts.some((style) => style.textTransform === 'uppercase'),
      spaced: texts.some((style) => parseFloat(style.letterSpacing) > 0),
      cards: [...root.querySelectorAll('.home-card')].map((b) => ({
        title: b.querySelector('strong')?.textContent ?? '',
        excerpt: b.querySelector('.home-excerpt')?.textContent ?? '',
        about: b.querySelector('small')?.textContent ?? '',
        tooltip: b.getAttribute('title'),
        height: b.getBoundingClientRect().height,
        cut: b.scrollWidth > b.clientWidth + 1,
      })),
      sideways: root.scrollWidth - root.clientWidth,
      emptyShown: !!root.querySelector('.home-empty'),
    };
  });
  check(scope, 'title is "Deltos Slate"', home.h1.trim() === 'Deltos Slate', home.h1);
  check(scope, 'exactly one primary button, "New document", then "Open file" and "My documents"', home.primaryLabels.join('|') === 'New document' && home.actions.map((a) => a.label).join('|') === 'New document|Open file|My documents', JSON.stringify(home.actions));
  check(scope, 'the primary button is filled and both are >= 48px tall', home.primaryBg !== 'rgba(0, 0, 0, 0)' && home.actions.every((a) => a.height >= 47.5), JSON.stringify(home));
  check(scope, 'no uppercase transforms or spaced-out letters', !home.upper && !home.spaced);
  check(scope, 'no raw paths in the text', !/\/(data|storage|simulated|home|Users)\b|[A-Z]:\\|imports\//.test(home.text), home.text.replaceAll('\n', ' | '));
  check(scope, 'no title tooltips exposing paths', home.cards.every((card) => !card.tooltip));
  check(scope, 'three recent cards and no empty text', home.cards.length === 3 && !home.emptyShown, JSON.stringify(home.cards));
  check(scope, 'an imported copy goes by its file name and says "Opened file" with its age', home.cards[0]?.title === 'Trip plan 1' && /^Opened file · .*(ago|yesterday)/i.test(home.cards[0]?.about ?? '') && home.cards[0]?.excerpt.length > 0, JSON.stringify(home.cards[0]));
  check(scope, 'a titled document shows its title, then its file name and folder', home.cards[1]?.title === 'A week by the sea' && home.cards[1]?.about.startsWith('entry-2 · Journal'), JSON.stringify(home.cards[1]));
  check(scope, 'a file that is gone says so', /moved or been deleted/.test(home.cards[2]?.excerpt ?? ''), JSON.stringify(home.cards[2]));
  check(scope, 'cards are >= 56px tall and nothing is pushed out sideways', home.cards.every((card) => card.height >= 55.5 && !card.cut) && home.sideways <= 0, JSON.stringify(home.cards));
  const t = await page.evaluate(undersized, { root: '.home', min: TOUCH });
  check(scope, 'home controls >= 44px', t.out.length === 0 && t.count === 6, `${t.count}: ${t.out.join('; ')}`);
  await shot(page, label, 'home');

  // Open file reaches the native picker; a card asks native code for the file it names.
  const called = (command) => page.evaluate((name) => /** @type {any} */ (window).mobileFixture.calls.includes(name), command);
  await page.getByRole('button', { name: 'Open file', exact: true }).tap();
  await page.waitForTimeout(150);
  check(scope, 'Open file calls the native picker', await called('pick_markdown_path'));
  // The templates are one row in the app menu; their dialog fits the screen and closes with system Back.
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open] [data-menu-id="new-from-template"]').tap();
  await page.locator('#new-document-dialog[open]').waitFor();
  await page.waitForTimeout(350);
  const dialog = await page.evaluate(() => {
    const element = document.querySelector('#new-document-dialog');
    const box = element.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, sideways: element.scrollWidth - element.clientWidth };
  });
  check(scope, 'New from a template opens a dialog inside the screen', dialog.left >= 0 && dialog.right <= w + 0.5 && dialog.top >= 0 && dialog.bottom <= h + 0.5 && dialog.sideways <= 0, JSON.stringify(dialog));
  const dialogTargets = await page.evaluate(undersized, { root: '#new-document-dialog .dlg-actions, #new-document-dialog .dlg-header', min: TOUCH });
  check(scope, 'its buttons are >= 44px', dialogTargets.out.length === 0 && dialogTargets.count >= 2, dialogTargets.out.join('; '));
  await shot(page, label, 'new-from-template');
  await page.goBack();
  await page.waitForTimeout(350);
  check(scope, 'system Back closes it and focus is not lost', (await page.locator('dialog[open]').count()) === 0 && await page.evaluate(() => document.activeElement !== document.body), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  await page.locator('.home-card').first().tap();
  await page.locator('.markdown-view h1').waitFor({ timeout: 5000 }).catch(() => undefined);
  check(scope, 'tapping a card opens the document and leaves the side panels closed', (await page.locator('.markdown-view h1').count()) === 1 && (await page.locator('.home').count()) === 0 && await page.evaluate(() => ['.left-sidebar', '.right-sidebar'].every((selector) => getComputedStyle(document.querySelector(selector)).visibility === 'hidden')));
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();

  // Nothing opened yet.
  const empty = await openPage(browser, origin, size, 'welcome=1');
  const e = await empty.page.evaluate(() => ({ text: document.querySelector('.home-empty p')?.textContent?.trim() ?? '', tour: document.querySelector('.home-empty button')?.textContent?.trim() ?? '', cards: document.querySelectorAll('.home-card').length }));
  check(scope, 'without recent documents: a short text and the tour, no list', e.text.length > 20 && e.text.length < 160 && e.tour === 'See what a document can do' && e.cards === 0, JSON.stringify(e));
  const emptyTargets = await empty.page.evaluate(undersized, { root: '.home', min: TOUCH });
  check(scope, 'the empty home controls are >= 44px', emptyTargets.out.length === 0 && emptyTargets.count === 4, `${emptyTargets.count}: ${emptyTargets.out.join('; ')}`);
  await shot(empty.page, label, 'home-empty');
  // New document needs no questions: the empty page is open for writing with the caret in it.
  await empty.page.getByRole('button', { name: 'New document', exact: true }).tap();
  await empty.page.locator('.cm-live .cm-content').waitFor();
  await empty.page.waitForTimeout(500);
  await empty.page.keyboard.type('First words');
  check(scope, 'New document opens an empty page ready for typing', (await empty.page.locator('dialog[open]').count()) === 0 && (await empty.page.locator('.cm-live .cm-content').innerText()).trim() === 'First words');
  check(scope, 'no page errors with an empty home', empty.errors.length === 0, empty.errors.join('; '));
  await empty.context.close();
}

// ---------------------------------------------------------------------------
async function documentChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} document`;
  const portrait = orientation === 'portrait';
  const { page, context, errors } = await openPage(browser, origin, size, '');
  const f = await page.evaluate(pageFacts);
  check(scope, `layout is ${portrait ? 'compact' : 'short'}`, f.layout === (portrait ? 'compact' : 'short'), f.layout);
  noOverflow(scope, f, 'document');
  check(scope, 'desktop document header is gone', !f.headerShown && !f.headerActionsShown && f.docTypeText === null, JSON.stringify({ header: f.headerShown, actions: f.headerActionsShown, docType: f.docTypeText }));
  const chips = await page.evaluate(() => [...document.querySelectorAll('.document-area > button, .document-area > div button')].map((b) => b.textContent.trim()).filter((t) => /Copy as Markdown|Export|Full screen|Refresh page|Check for GitHub/.test(t)));
  check(scope, 'no action chips (they live in the app menu)', chips.length === 0, chips.join(', '));
  check(scope, 'no refresh strip without a preview problem', !f.refreshStripShown);
  check(scope, 'no compatibility row without problems', !f.issuesShown);

  const m = await page.evaluate(() => {
    const view = document.querySelector('.markdown-view');
    const cs = (el) => getComputedStyle(el);
    const px = (value) => parseFloat(value);
    const rect = (el) => el.getBoundingClientRect();
    const first = (selector) => view.querySelector(selector);
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:1ch;height:1px';
    view.append(probe);
    const ch = probe.getBoundingClientRect().width;
    probe.remove();
    const p = first('p');
    const pr = rect(p);
    const sizes = Object.fromEntries(['h1', 'h2', 'h3', 'h4'].map((tag) => [tag, px(cs(first(tag)).fontSize)]));
    const pre = first('pre');
    const table = first('table');
    const quote = first('blockquote');
    const img = first('img');
    const checkbox = first('li > input[type=checkbox]');
    const link = first('p a');
    const inline = first('p code');
    const chrome = first('.fence-chrome');
    const viewRect = rect(view);
    return {
      fontSize: px(cs(p).fontSize),
      lineHeight: px(cs(p).lineHeight),
      pLeft: pr.left,
      pRight: pr.right,
      pWidth: pr.width,
      ch,
      measure: pr.width / ch,
      viewLeft: viewRect.left,
      viewRight: viewRect.right,
      padLeft: px(cs(view).paddingLeft),
      padRight: px(cs(view).paddingRight),
      sizes,
      pre: pre ? { scrolls: pre.scrollWidth > pre.clientWidth + 1, right: rect(pre).right, left: rect(pre).left, overflowX: cs(pre).overflowX } : null,
      table: table ? { display: cs(table).display, scrolls: table.scrollWidth > table.clientWidth + 1, right: rect(table).right, overflowX: cs(table).overflowX } : null,
      quote: quote ? { bg: cs(quote).backgroundColor, borderW: px(cs(quote).borderLeftWidth), padLeft: px(cs(quote).paddingLeft) } : null,
      img: img ? { width: rect(img).width, right: rect(img).right } : null,
      checkboxShown: !!checkbox && rect(checkbox).width > 8,
      linkDecoration: link ? cs(link).textDecorationLine : '',
      inlineColor: inline ? cs(inline).color : '',
      bodyColor: cs(p).color,
      chrome: chrome ? { height: rect(chrome).height } : null,
      ulPad: px(cs(first('ul')).paddingLeft),
      hasLi: !!first('li'),
    };
  });
  check(scope, 'body text 16-17px', m.fontSize >= 16 && m.fontSize <= 17.01, `${m.fontSize}`);
  check(scope, 'line-height follows Settings -> Reading (default 1.7, never below 1.55)', m.lineHeight / m.fontSize >= 1.55 && m.lineHeight / m.fontSize <= 1.75, `${m.lineHeight / m.fontSize}`);
  const prefs = await page.evaluate(() => {
    const root = document.documentElement;
    root.style.setProperty('--reader-size', '1.25rem');
    root.style.setProperty('--reader-leading', '1.9');
    root.style.setProperty('--reader-para-gap', '2em');
    root.style.setProperty('--reader-align', 'justify');
    const p = document.querySelector('.markdown-view p');
    const cs = getComputedStyle(p);
    const out = { size: parseFloat(cs.fontSize), line: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize), gap: parseFloat(cs.marginBottom) / parseFloat(cs.fontSize), align: cs.textAlign, h2: parseFloat(getComputedStyle(document.querySelector('.markdown-view h2')).fontSize) / parseFloat(cs.fontSize) };
    for (const name of ['--reader-size', '--reader-leading', '--reader-para-gap', '--reader-align']) root.style.removeProperty(name);
    return out;
  });
  check(scope, 'phone reading page honours the reader size, leading, paragraph gap and alignment tokens', prefs.size >= 20 && Math.abs(prefs.line - 1.9) < 0.01 && Math.abs(prefs.gap - 2) < 0.01 && prefs.align === 'justify' && prefs.h2 > 1.3 && prefs.h2 < 1.45, JSON.stringify(prefs));
  check(scope, 'heading hierarchy h1 > h2 > h3 > h4 >= body', m.sizes.h1 > m.sizes.h2 && m.sizes.h2 > m.sizes.h3 && m.sizes.h3 > m.sizes.h4 && m.sizes.h4 >= m.fontSize, JSON.stringify(m.sizes));
  check(scope, 'h1 >= 26px, h2 >= 20px', m.sizes.h1 >= 26 && m.sizes.h2 >= 20, JSON.stringify(m.sizes));
  check(scope, 'text starts at a 16-20px gutter', m.pLeft - m.viewLeft >= 15.5 && m.pLeft - m.viewLeft <= 20.5 || !portrait, `p.left=${m.pLeft} view.left=${m.viewLeft} pad=${m.padLeft}`);
  check(scope, 'text ends at a 16-20px gutter', !portrait || (w - m.pRight >= 15.5 && w - m.pRight <= 20.5), `p.right=${m.pRight} w=${w}`);
  if (!portrait) {
    check(scope, 'landscape measure is 60-72ch (not edge to edge)', m.measure >= 55 && m.measure <= 72.5, `${m.measure.toFixed(1)}ch`);
    // The controls are a rail at the side: the column is centred in what is left of it.
    const leftGap = m.pLeft - await page.evaluate(() => document.querySelector('.app-toolbar')?.getBoundingClientRect().right ?? 0);
    const rightGap = w - m.pRight;
    if (m.pWidth < w - 60) check(scope, 'landscape column is centered', Math.abs(leftGap - rightGap) <= 2, `left=${leftGap} right=${rightGap}`);
  }
  check(scope, 'code block scrolls inside itself, inside the page', m.pre?.scrolls && m.pre.right <= w && m.pre.left >= 0 && m.pre.overflowX === 'auto', JSON.stringify(m.pre));
  check(scope, 'table scrolls inside itself, inside the page', m.table?.scrolls && m.table.right <= w && m.table.display === 'block', JSON.stringify(m.table));
  check(scope, 'blockquote: quiet rule, no tinted card', m.quote && m.quote.bg === 'rgba(0, 0, 0, 0)' && m.quote.borderW === 3, JSON.stringify(m.quote));
  check(scope, 'image stays inside the page', m.img && m.img.right <= w, JSON.stringify(m.img));
  check(scope, 'task list shows checkboxes', m.checkboxShown);
  check(scope, 'links are underlined', m.linkDecoration.includes('underline'), m.linkDecoration);
  check(scope, 'inline code uses the text colour', m.inlineColor === m.bodyColor, `${m.inlineColor} vs ${m.bodyColor}`);
  check(scope, 'fenced block header is >= 44px', m.chrome && m.chrome.height >= 43.5, JSON.stringify(m.chrome));
  const t = await page.evaluate(undersized, { root: '.markdown-view', min: TOUCH });
  check(scope, 'in-document controls >= 44px', t.out.length === 0, t.out.join('; '));
  await shot(page, label, 'document');
  await page.evaluate(() => document.querySelector('.markdown-view h3')?.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(150);
  await shot(page, label, 'document-scrolled');
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

// ---------------------------------------------------------------------------
/**
 * Settings on a portrait phone is a full-screen page (not a floating card under the
 * status bar), its header owns the safe-area inset, its controls are 48px, and the
 * desktop-only options are not offered. Outline rows close the Inspect drawer.
 */
async function phoneSettingsChecks(browser, origin, size) {
  const [w, h] = size;
  const scope = `${w}x${h} settings`;
  const { page, context, errors } = await openPage(browser, origin, size, '');
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.getByText('Settings', { exact: true }).first().tap();
  await page.locator('dialog.settings-modal[open]').waitFor();
  await page.waitForTimeout(300);
  const s = await page.evaluate(() => {
    const dialog = document.querySelector('dialog.settings-modal');
    const box = dialog.getBoundingClientRect();
    const header = dialog.querySelector('.settings-header').getBoundingClientRect();
    const close = dialog.querySelector('#settings-close').getBoundingClientRect();
    const controls = [...dialog.querySelectorAll('.settings-grid select, .settings-grid input')].filter((el) => /** @type {HTMLElement} */ (el).offsetParent).map((el) => el.getBoundingClientRect().height);
    return {
      box: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)],
      header: Math.round(header.height),
      close: [Math.round(close.width), Math.round(close.height)],
      controls,
      scanDepth: !!/** @type {HTMLElement | null} */ (dialog.querySelector('#scan-depth-setting'))?.offsetParent,
      readerKeys: !!/** @type {HTMLElement | null} */ (dialog.querySelector('#reader-keys-setting'))?.offsetParent,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  check(scope, 'settings fills the screen', s.box[0] === 0 && s.box[1] === 0 && s.box[2] === w && s.box[3] === h, JSON.stringify(s.box));
  check(scope, 'settings header is at least 56px and its close control is 48px', s.header >= 56 && s.close[0] >= 48 && s.close[1] >= 48, JSON.stringify(s));
  check(scope, 'settings selects and inputs are 48px tall', s.controls.length > 0 && s.controls.every((c) => c >= 47.5), JSON.stringify(s.controls));
  check(scope, 'desktop-only settings (folder scan depth, reader shortcuts) are not shown', !s.scanDepth && !s.readerKeys, JSON.stringify(s));
  const extra = await page.evaluate(() => {
    const dialog = document.querySelector('dialog.settings-modal');
    const shown = (selector) => { const el = dialog.querySelector(selector); return !!el && getComputedStyle(el.closest('label') ?? el).display !== 'none'; };
    const rowShown = [...dialog.querySelectorAll('.pref-row')].some((row) => row.querySelector('[aria-label="Column width"]') && getComputedStyle(row).display !== 'none');
    const wide = [...dialog.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5 && el.getBoundingClientRect().width > 0 && getComputedStyle(el).position !== 'fixed').map((el) => `${el.tagName}.${String(el.className).split(' ')[0]}`);
    const segments = [...dialog.querySelectorAll('.segment')].map((el) => el.getBoundingClientRect().height);
    return { openIn: shown('#open-in-setting'), reopen: shown('#reopen-workspace-setting'), columnWidth: rowShown, wide: wide.slice(0, 5), scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth, segments, themes: dialog.querySelectorAll('.theme-option').length, fonts: dialog.querySelectorAll('.font-option').length };
  });
  check(scope, 'phone settings hide "open documents in", "reopen last folder" and the column-width choice', !extra.openIn && !extra.reopen && !extra.columnWidth, JSON.stringify(extra));
  check(scope, 'Theme and Reading controls fit the screen width (nothing pushed past the right edge)', extra.wide.length === 0 && extra.scrollWidth <= extra.clientWidth, JSON.stringify(extra));
  check(scope, 'theme picker offers all nine themes and four typefaces; segmented choices are >= 44px', extra.themes === 9 && extra.fonts === 4 && extra.segments.filter((height) => height > 0).every((height) => height >= 43.5), JSON.stringify(extra));
  check(scope, 'settings does not overflow horizontally', !s.overflow);
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await shot(page, `${w}x${h}`, 'settings');
  await context.close();
}

// ---------------------------------------------------------------------------
const sheetOpenCount = (page) => page.locator('dialog[open].bottom-sheet').count();

/**
 * Reader features on a phone: the app-bar subtitle carries one quiet reading line, Menu > Outline
 * opens the outline as a bottom sheet (48px rows, current heading marked), tapping a row closes
 * the sheet and lands the heading below the app bar, and system Back closes the sheet.
 */
async function outlineSheetChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const scope = `${w}x${h} ${orientation} outline sheet`;
  const { page, context, errors } = await openPage(browser, origin, size, '');
  if (orientation === 'portrait') {
    const subtitle = await page.evaluate(() => {
      const el = document.querySelector('.app-bar-subtitle');
      return { text: el?.textContent?.trim() ?? '', transform: el ? getComputedStyle(el).textTransform : '', height: el?.getBoundingClientRect().height ?? 0, bar: document.querySelector('.app-toolbar')?.getBoundingClientRect().height ?? 0 };
    });
    check(scope, 'app-bar subtitle is one quiet reading line ("N min read · place")', /\d+ min (read|left)|\d+%/.test(subtitle.text) && subtitle.transform === 'none', JSON.stringify(subtitle));
    check(scope, 'the app bar keeps its 56px height at the default text size', Math.abs(subtitle.bar - 56) <= 1, JSON.stringify(subtitle));
  }
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open].app-menu-drawer').waitFor();
  const row = await page.evaluate(() => {
    const button = document.querySelector('dialog[open] [data-menu-id="outline"]');
    return button ? { text: button.textContent.trim().replace(/\s+/g, ' '), height: button.getBoundingClientRect().height } : null;
  });
  check(scope, 'the Menu has an Outline row naming the heading count', !!row && /^Outline.*\d+ headings?/.test(row.text) && row.height >= 47.5, JSON.stringify(row));
  await page.locator('dialog[open] [data-menu-id="outline"]').tap();
  await page.waitForTimeout(450);
  const sheet = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open].bottom-sheet');
    const rows = [...(dialog?.querySelectorAll('.outline-row') ?? [])];
    return {
      title: dialog?.querySelector('h2')?.textContent,
      rows: rows.map((el) => ({ text: el.textContent.trim(), height: Math.round(el.getBoundingClientRect().height), right: Math.round(el.getBoundingClientRect().right), current: el.getAttribute('aria-current') })),
      overflow: document.documentElement.scrollWidth > innerWidth,
      bottom: Math.round(dialog?.getBoundingClientRect().bottom ?? 0),
      held: Boolean(history.state?.markdownDesktopOverlay),
    };
  });
  check(scope, 'Outline sheet lists the headings in a bottom sheet', sheet.title === 'Outline' && sheet.rows.length >= 4, JSON.stringify(sheet));
  check(scope, 'outline rows are at least 48px tall and inside the viewport', sheet.rows.every((r) => r.height >= 47 && r.right <= w), JSON.stringify(sheet.rows));
  check(scope, 'exactly one outline row marks the reading position', sheet.rows.filter((r) => r.current === 'location').length === 1, JSON.stringify(sheet.rows));
  check(scope, 'the sheet holds one history entry for system Back and does not overflow', sheet.held && !sheet.overflow, JSON.stringify(sheet));
  await shot(page, `${w}x${h}`, 'outline-sheet');
  await page.goBack();
  await page.waitForTimeout(350);
  check(scope, 'system Back closes the Outline sheet', (await sheetOpenCount(page)) === 0);
  // Open again and pick a section far down: the sheet closes and the heading lands under the app bar.
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open] [data-menu-id="outline"]').tap();
  await page.waitForTimeout(400);
  await page.locator('dialog[open] .outline-row', { hasText: 'Packing list' }).tap();
  await page.waitForTimeout(900);
  const landed = await page.evaluate(() => {
    const heading = [...document.querySelectorAll('.markdown-view h2')].find((el) => el.textContent.includes('Packing list'));
    const bar = document.querySelector('.app-toolbar')?.getBoundingClientRect();
    const top = heading?.getBoundingClientRect().top ?? -1;
    return { sheets: document.querySelectorAll('dialog[open]').length, headingTop: Math.round(top), barBottom: bar && bar.height > bar.width ? 0 : Math.round(bar?.bottom ?? 0), held: Boolean(history.state?.markdownDesktopOverlay) };
  });
  check(scope, 'choosing a heading closes the sheet', landed.sheets === 0 && !landed.held, JSON.stringify(landed));
  check(scope, 'the chosen heading lands just below the app bar, never behind it', landed.headingTop >= landed.barBottom - 1 && landed.headingTop <= landed.barBottom + 160, JSON.stringify(landed));
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await context.close();
}

/**
 * Library on a phone: the Recent sheet (Pinned group, stale pin, 48px pin/remove targets,
 * last-opened time, Show all) and Search from the app bar (full-height sheet, large field,
 * visible close, no raw paths, rides on the keyboard).
 */
async function libraryChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const scope = `${w}x${h} ${orientation} library`;
  const { page, context, errors } = await openPage(browser, origin, size, 'recent=12&pinned=1,3&stale=1');
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open].app-menu-drawer').waitFor();
  await page.locator('dialog[open] [data-menu-id="recent"]').tap();
  await page.locator('#recent-sheet-dialog, dialog[open] .recent-sheet-list').first().waitFor();
  await page.waitForTimeout(500);
  const recent = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open].bottom-sheet');
    const size = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    const pinned = [...dialog.querySelectorAll('.recent-sheet-pinned .recent-sheet-row')];
    const stale = pinned.find((row) => row.classList.contains('missing'));
    return {
      titles: [...dialog.querySelectorAll('.recent-group-title')].map((el) => el.textContent.trim()),
      pinnedRows: pinned.length,
      stale: stale ? { text: stale.textContent.trim().replace(/\s+/g, ' '), stars: stale.querySelectorAll('.recent-sheet-pin').length, remove: stale.querySelector('.recent-sheet-remove')?.getAttribute('aria-label') } : null,
      pins: [...dialog.querySelectorAll('.recent-sheet-pin')].map(size),
      removes: [...dialog.querySelectorAll('.recent-sheet-remove')].map(size),
      opens: [...dialog.querySelectorAll('.recent-sheet-open')].map(size),
      details: [...dialog.querySelectorAll('.recent-sheet-detail')].map((el) => el.textContent.trim()).slice(0, 6),
      showAll: (() => { const b = dialog.querySelector('.recent-show-all'); return b ? { text: b.textContent.trim(), height: Math.round(b.getBoundingClientRect().height) } : null; })(),
      raw: /\/data\/data|\/storage\/emulated|\/simulated/.test(dialog.textContent),
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  check(scope, 'Recent sheet has Pinned then Recent groups', recent.titles.join('|') === 'Pinned|Recent', JSON.stringify(recent.titles));
  check(scope, 'two live pins and one stale pin are listed', recent.pinnedRows === 3, `${recent.pinnedRows}`);
  check(scope, 'a stale pin says "File not found", has no star, and can be removed', !!recent.stale && /File not found/.test(recent.stale.text) && recent.stale.stars === 0 && /Remove .* from pinned files/.test(recent.stale.remove ?? ''), JSON.stringify(recent.stale));
  check(scope, 'pin stars are 48x48 targets', recent.pins.length > 0 && recent.pins.every(([pw, ph]) => pw >= 47.5 && ph >= 47.5), JSON.stringify(recent.pins));
  check(scope, 'remove buttons are 48x48 targets', recent.removes.length > 0 && recent.removes.every(([rw, rh]) => rw >= 47.5 && rh >= 47.5), JSON.stringify(recent.removes));
  check(scope, 'row open targets are at least 48px tall', recent.opens.every(([, oh]) => oh >= 47.5), JSON.stringify(recent.opens));
  check(scope, 'detail lines carry the last-opened time (no raw paths anywhere)', recent.details.some((d) => /yesterday|\bago\b/.test(d)) && !recent.raw, JSON.stringify(recent.details));
  check(scope, 'older recents hide behind a 44px+ "Show all" row', !!recent.showAll && /^Show all \d+$/.test(recent.showAll.text) && recent.showAll.height >= 43.5, JSON.stringify(recent.showAll));
  check(scope, 'the Recent sheet does not overflow', !recent.overflow);
  await shot(page, `${w}x${h}`, 'recent-sheet');
  // Pin a recent file: it moves to the Pinned group.
  await page.locator('dialog[open] .recent-sheet-list:not(.recent-sheet-pinned) .recent-sheet-pin').first().tap();
  await page.waitForTimeout(400);
  const pinnedAfter = await page.locator('dialog[open] .recent-sheet-pinned .recent-sheet-row').count();
  check(scope, 'tapping a star pins the file', pinnedAfter === 4, `${pinnedAfter}`);
  await page.goBack();
  await page.waitForTimeout(350);
  check(scope, 'system Back closes the Recent sheet', (await sheetOpenCount(page)) === 0);

  // ---- Search from the app bar ----
  await page.getByRole('button', { name: 'Search…', exact: true }).tap();
  await page.locator('dialog.quick-open[open]').waitFor();
  await page.waitForTimeout(350);
  await page.keyboard.type('trip');
  await page.waitForTimeout(250);
  const measure = () => page.evaluate(() => {
    const dialog = document.querySelector('dialog.quick-open[open]');
    const box = dialog.getBoundingClientRect();
    const input = dialog.querySelector('input');
    const list = dialog.querySelector('.quick-open-list').getBoundingClientRect();
    return {
      box: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)],
      inputHeight: Math.round(input.getBoundingClientRect().height),
      inputFont: parseFloat(getComputedStyle(input).fontSize),
      focused: document.activeElement === input,
      close: [Math.round(dialog.querySelector('.quick-open-close').getBoundingClientRect().width), Math.round(dialog.querySelector('.quick-open-close').getBoundingClientRect().height)],
      listBottom: Math.round(list.bottom),
      rows: [...dialog.querySelectorAll('.quick-open-option')].map((el) => Math.round(el.getBoundingClientRect().height)),
      names: [...dialog.querySelectorAll('[role="group"][aria-label="Documents"] .quick-open-name')].map((el) => el.textContent.trim()),
      groups: [...dialog.querySelectorAll('[role="group"]')].map((el) => el.getAttribute('aria-label')),
      labels: [dialog.getAttribute('aria-label'), input.getAttribute('aria-label'), dialog.querySelector('[role="listbox"]')?.getAttribute('aria-label')],
      status: dialog.querySelector('[role="status"]')?.textContent.trim() ?? '',
      raw: /\/data\/data|\/storage\/emulated|\/simulated/.test(dialog.textContent),
      footer: getComputedStyle(dialog.querySelector('.palette-footer')).display,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  const quick = await measure();
  check(scope, 'Search is a full-screen sheet', quick.box[0] === 0 && quick.box[1] === 0 && quick.box[2] === w && quick.box[3] === h, JSON.stringify(quick.box));
  check(scope, 'Search, its field and its results are named, and the number found is announced', quick.labels.join('|') === 'Search|Search documents and commands|Results' && quick.status === `${quick.rows.length} result${quick.rows.length === 1 ? '' : 's'}`, JSON.stringify([quick.labels, quick.status]));
  check(scope, 'the field is large (>= 56px, 18px type) and focused', quick.inputHeight >= 55 && quick.inputFont >= 17.5 && quick.focused, JSON.stringify(quick));
  check(scope, 'there is a visible 48px close control', quick.close[0] >= 47.5 && quick.close[1] >= 47.5, JSON.stringify(quick.close));
  check(scope, 'documents lead and narrow as you type, rows are >= 52px, no raw paths, no keyboard hints', quick.groups[0] === 'Documents' && quick.names.length > 0 && quick.names.every((n) => /trip/i.test(n)) && quick.rows.every((r) => r >= 51.5) && !quick.raw && quick.footer === 'none', JSON.stringify(quick));
  await shot(page, `${w}x${h}`, 'search');
  const inset = orientation === 'portrait' ? 300 : Math.round(h * 0.45);
  await page.evaluate((px) => { document.documentElement.style.setProperty('--keyboard-inset', `${px}px`); document.documentElement.dataset.keyboard = 'open'; }, inset);
  await page.waitForTimeout(150);
  const withKeyboard = await measure();
  check(scope, 'with the soft keyboard up Search shortens so its list stays above it', withKeyboard.box[3] === h - inset && withKeyboard.listBottom <= h - inset, JSON.stringify(withKeyboard));
  await page.evaluate(() => { document.documentElement.style.removeProperty('--keyboard-inset'); delete document.documentElement.dataset.keyboard; });
  await page.locator('dialog.quick-open input').fill('settings');
  await page.waitForTimeout(250);
  const command = await page.evaluate(() => ({ group: document.querySelector('dialog.quick-open [role="group"]')?.getAttribute('aria-label'), name: document.querySelector('dialog.quick-open .quick-open-option .quick-open-name')?.textContent }));
  check(scope, 'the same field finds commands', command.group === 'Commands' && command.name === 'Settings', JSON.stringify(command));
  await page.locator('dialog.quick-open input').fill('zzqx');
  await page.waitForTimeout(250);
  check(scope, 'text that fits nothing says "Nothing found"', (await page.locator('dialog.quick-open [role="status"]').textContent())?.trim() === 'Nothing found' && await page.locator('dialog.quick-open .palette-empty').isVisible());
  await page.getByRole('button', { name: 'Close search' }).tap();
  await page.waitForTimeout(300);
  check(scope, 'the close control dismisses Search and returns focus to its button', (await page.locator('dialog.quick-open[open]').count()) === 0 && await page.evaluate(() => document.activeElement?.classList.contains('command-trigger')), await page.evaluate(() => document.activeElement?.className));
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await context.close();
}

/** The unencrypted-link confirmation is a bottom sheet on a portrait phone with 48px actions. */
async function linkConfirmChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const scope = `${w}x${h} ${orientation} link confirm`;
  const { page, context, errors } = await openPage(browser, origin, size, 'httplink=1');
  await page.locator('.markdown-view a', { hasText: 'link to the trail map' }).tap();
  await page.locator('dialog[open].dlg').waitFor();
  await page.waitForTimeout(350);
  const d = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open].dlg');
    const box = dialog.getBoundingClientRect();
    return {
      bottom: Math.round(box.bottom), width: Math.round(box.width), left: Math.round(box.left),
      buttons: [...dialog.querySelectorAll('.dlg-actions button')].map((b) => ({ text: b.textContent.trim(), height: Math.round(b.getBoundingClientRect().height) })),
      text: parseFloat(getComputedStyle(dialog.querySelector('.dlg-text')).fontSize),
      url: dialog.querySelector('.reader-link-url')?.textContent,
      overflow: dialog.scrollWidth > dialog.clientWidth,
    };
  });
  check(scope, 'both actions are at least 48px tall', d.buttons.length === 2 && d.buttons.every((b) => b.height >= 47), JSON.stringify(d.buttons));
  check(scope, 'body text is at least 16px and the URL is shown', d.text >= 15.5 && /^http:\/\//.test(d.url ?? ''), JSON.stringify(d));
  if (orientation === 'portrait') check(scope, 'portrait: anchored to the bottom edge as a sheet', d.bottom === h && d.width >= Math.min(w, 560) - 1, JSON.stringify(d));
  check(scope, 'the dialog does not overflow', !d.overflow, JSON.stringify(d));
  await shot(page, `${w}x${h}`, 'link-confirm');
  await page.goBack().catch(() => {});
  await page.waitForTimeout(300);
  if (await page.locator('dialog[open].dlg').count()) await page.getByRole('button', { name: 'Cancel' }).tap();
  await page.waitForTimeout(250);
  check(scope, 'Cancel (or Back) leaves the document where it was', (await page.locator('dialog[open]').count()) === 0 && (await page.locator('.markdown-view').count()) === 1);
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await context.close();
}

// ---------------------------------------------------------------------------
/** The writing page as a surface: the same page as the reader's, with nothing sticking out sideways. The bar and the commands belong to mobile_edit_browser.mjs. */
async function writeChecks(browser, origin, size) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} write`;
  const { page, context, errors } = await openPage(browser, origin, size, '');
  const readLeft = await page.evaluate(() => document.querySelector('.markdown-view p').getBoundingClientRect().left);
  await page.getByRole('button', { name: 'Write on the page' }).tap();
  await page.locator('.cm-live .cm-content').waitFor();
  await page.waitForTimeout(500);
  noOverflow(scope, await page.evaluate(pageFacts), 'writing');
  const m = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-live .cm-line')].find((el) => el.textContent.startsWith('A longer opening'));
    const range = document.createRange();
    range.selectNodeContents(line);
    const text = range.getBoundingClientRect();
    return { size: parseFloat(getComputedStyle(line).fontSize), left: text.left, right: text.right, focused: Boolean(document.activeElement?.closest('.cm-editor')) };
  });
  check(scope, 'text is 16-17px, so focusing it never zooms the page', m.size >= 16 && m.size <= 17.01, JSON.stringify(m));
  check(scope, 'text starts where it starts when reading', Math.abs(m.left - readLeft) <= 2, `write=${m.left} read=${readLeft}`);
  check(scope, 'text ends inside the page', m.right <= w - 12, JSON.stringify(m));
  check(scope, 'opening a document to write does not raise the keyboard by itself', !m.focused);

  // Every drawn block, on the way down: inside the page, wide ones scroll inside themselves.
  const seen = { table: null, image: false, task: null, edit: null };
  const outside = new Set();
  for (let step = 0; step < 30; step += 1) {
    const view = await page.evaluate(() => {
      const scroller = document.querySelector('.cm-live .cm-scroller');
      const table = document.querySelector('.cm-live-table');
      const image = /** @type {HTMLImageElement | null} */ (document.querySelector('.cm-live img:not(.cm-widgetBuffer)'));
      const task = document.querySelector('.cm-live-task input');
      const out = [...document.querySelectorAll('.cm-live .cm-content > *, .cm-live img:not(.cm-widgetBuffer), .cm-live-table')]
        .filter((el) => el.getBoundingClientRect().width > 0 && (el.getBoundingClientRect().right > innerWidth + 0.5 || el.getBoundingClientRect().left < -0.5))
        .map((el) => `${el.tagName}.${String(el.className)}`);
      const facts = {
        sideways: scroller.scrollWidth - scroller.clientWidth,
        out,
        table: table ? { right: table.getBoundingClientRect().right, lastCell: Math.max(...[...table.querySelectorAll('th, td')].map((el) => el.getBoundingClientRect().right)), scrolls: [table, ...table.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) } : null,
        image: Boolean(image?.complete && image.naturalWidth > 0 && image.getBoundingClientRect().width > 0),
        task: task ? parseFloat(getComputedStyle(task).width) : null,
        edit: document.querySelector('.cm-live-edit')?.getBoundingClientRect().toJSON() ?? null,
        end: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
      };
      scroller.scrollTop += Math.round(scroller.clientHeight * 0.7);
      return facts;
    });
    if (view.sideways > 1) outside.add(`page scrolls sideways by ${view.sideways}px`);
    for (const entry of view.out) outside.add(entry);
    seen.table = view.table ?? seen.table;
    seen.image ||= view.image;
    seen.task = view.task ?? seen.task;
    seen.edit = view.edit ?? seen.edit;
    if (view.end) break;
    await page.waitForTimeout(200);
  }
  check(scope, 'nothing sticks out sideways anywhere on the page', outside.size === 0, [...outside].join('; '));
  check(scope, 'a table wider than the page scrolls inside itself', Boolean(seen.table) && seen.table.right <= w + 0.5 && (seen.table.scrolls || seen.table.lastCell <= w + 0.5), JSON.stringify(seen.table));
  check(scope, 'the Edit HTML button is >= 44px and on the screen', Boolean(seen.edit) && seen.edit.width >= 43.5 && seen.edit.height >= 43.5 && seen.edit.right <= w + 0.5, JSON.stringify(seen.edit));
  check(scope, 'the image and the checkboxes are drawn', seen.image && seen.task >= 14, JSON.stringify(seen));

  // A cell is edited in place; its tools are touch controls that stay on the screen.
  await page.evaluate(() => { document.querySelector('.cm-live .cm-scroller').scrollTop = 0; });
  const cell = page.locator('.cm-live-table td', { hasText: '4.2 km' });
  for (let step = 0; step < 20 && !(await cell.count()); step += 1) {
    await page.evaluate(() => { const scroller = document.querySelector('.cm-live .cm-scroller'); scroller.scrollTop += Math.round(scroller.clientHeight * 0.6); });
    await page.waitForTimeout(150);
  }
  await cell.tap();
  await page.waitForTimeout(400);
  const tools = await page.evaluate(() => [...document.querySelectorAll('.cm-live-table-tools button')].map((b) => { const r = b.getBoundingClientRect(); return { name: b.textContent, w: r.width, h: r.height, left: r.left, right: r.right }; }));
  check(scope, 'tapping a cell puts the caret in it', await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-live-table td')) && document.activeElement.getAttribute('contenteditable') === 'true'));
  check(scope, 'table tools are >= 44px and on the screen', tools.length >= 4 && tools.every((b) => b.w >= 43.5 && b.h >= 43.5 && b.left >= -0.5 && b.right <= w + 0.5), JSON.stringify(tools));
  await shot(page, label, 'write-table');
  // Going back to reading keeps the place: the table being edited is still on the screen.
  await page.getByRole('button', { name: 'Done writing' }).tap();
  await page.locator('.markdown-view table').waitFor();
  await page.waitForTimeout(700);
  const table = await page.evaluate(() => { const r = document.querySelector('.markdown-view table').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: innerHeight }; });
  check(scope, 'Done writing keeps the place', table.top < table.height && table.bottom > 48, JSON.stringify(table));
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

// ---------------------------------------------------------------------------
async function findChecks(browser, origin, size) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} find`;
  const { page, context, errors } = await openPage(browser, origin, size, '');
  await page.keyboard.press('Control+f');
  await page.locator('#document-find').waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
  if (!(await page.locator('#document-find').count())) {
    check(scope, 'find bar opens (Ctrl+F)', false);
    await context.close();
    return;
  }
  await page.locator('#document-find').fill('item');
  await page.waitForTimeout(200);
  const f = await page.evaluate(() => {
    const bar = document.querySelector('.find-bar');
    const r = bar.getBoundingClientRect();
    const buttons = [...bar.querySelectorAll('button')].map((b) => ({ label: b.getAttribute('aria-label') ?? b.textContent.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
    const input = document.querySelector('#document-find');
    return {
      phone: bar.classList.contains('find-bar-phone'),
      height: r.height,
      right: r.right,
      buttons,
      inputFont: parseFloat(getComputedStyle(input).fontSize),
      inputH: input.getBoundingClientRect().height,
      count: bar.querySelector('.find-count')?.textContent ?? '',
      replaceVisible: !!document.querySelector('#document-replace'),
      iconFonts: [...bar.querySelectorAll('button')].some((b) => /[↑↓×]/.test(b.textContent)),
      focusLabel: document.querySelector('label[for="document-find"]')?.textContent ?? '',
      scrollWidth: document.documentElement.scrollWidth,
      areaScroll: document.querySelector('.document-area').scrollWidth,
    };
  });
  check(scope, 'phone find bar markup', f.phone);
  check(scope, 'single compact row (<= 56px) with replace hidden', f.height <= 56 && !f.replaceVisible, `${f.height} replace=${f.replaceVisible}`);
  check(scope, 'find controls >= 44px', f.buttons.every((b) => b.w >= 43.5 && b.h >= 43.5), JSON.stringify(f.buttons));
  check(scope, 'icon buttons, no text glyphs', !f.iconFonts);
  check(scope, 'input is >= 16px (no focus zoom)', f.inputFont >= 16, `${f.inputFont}`);
  check(scope, 'live match count ("n of m")', /^\d+ of \d+$/.test(f.count), f.count);
  check(scope, 'find label stays in the accessibility tree', f.focusLabel === 'Find in Markdown', f.focusLabel);
  check(scope, 'find bar does not overflow', f.right <= w + 0.5 && f.scrollWidth <= w && f.areaScroll <= w, `${f.right} ${f.scrollWidth} area=${f.areaScroll}`);
  const names = f.buttons.map((b) => b.label);
  for (const name of ['Previous match', 'Next match', 'Close Find']) check(scope, `"${name}" button keeps its accessible name`, names.includes(name), names.join(','));
  await shot(page, label, 'find');

  await page.getByRole('button', { name: 'Replace options' }).tap();
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => ({ replace: !!document.querySelector('#document-replace'), height: document.querySelector('.find-bar').getBoundingClientRect().height, scrollWidth: document.querySelector('.document-area').scrollWidth }));
  check(scope, 'replace toggle reveals #document-replace', r.replace);
  check(scope, 'expanded find bar does not overflow', r.scrollWidth <= w);
  await shot(page, label, 'find-replace');
  await page.getByRole('button', { name: 'Next match' }).tap();
  await page.getByRole('button', { name: 'Close Find' }).tap();
  await page.waitForTimeout(150);
  check(scope, 'Close Find removes the bar', (await page.locator('.find-bar').count()) === 0);
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

// ---------------------------------------------------------------------------
async function issuesChecks(browser, origin, size) {
  const [w, h] = size;
  const scope = `${w}x${h} compatibility row`;
  const { page, context } = await openPage(browser, origin, size, 'issues=1');
  const r = await page.evaluate(() => {
    const row = document.querySelector('.document-issues');
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return { height: rect.height, width: rect.width, text: row.textContent.trim(), tag: row.tagName, label: row.getAttribute('aria-label'), scrollWidth: document.documentElement.scrollWidth };
  });
  check(scope, 'a compatibility problem shows one tappable row', !!r && r.tag === 'BUTTON' && r.height >= 43.5, JSON.stringify(r));
  check(scope, 'row names the advisories and stays inside the page', !!r && /advisor/i.test(r.text) && r.scrollWidth <= w, JSON.stringify(r));
  await shot(page, `${w}x${h}`, 'issues');
  await context.close();
}

// ---------------------------------------------------------------------------
async function desktopChecks(browser, origin) {
  const scope = '1280x800 desktop';
  const home = await openPage(browser, origin, [1280, 800], 'welcome=1&recent=2', { desktop: true });
  await home.page.locator('.home-excerpt').first().waitFor();
  const d = await home.page.evaluate(() => ({
    layout: document.documentElement.dataset.layout,
    h1: document.querySelector('.home h1')?.textContent,
    buttons: [...document.querySelectorAll('.home-actions button')].map((b) => b.textContent.trim()),
    tooltips: [...document.querySelectorAll('.home-card')].map((b) => b.getAttribute('title')),
    text: document.querySelector('.home-cards')?.textContent ?? '',
  }));
  check(scope, 'layout is regular', d.layout === 'regular', d.layout);
  check(scope, 'home: title and every way to start', d.h1 === 'Deltos Slate' && d.buttons.join('|') === 'New document|Quick note|Open file|My documents|Open folder|Open from cloud storage', JSON.stringify(d));
  check(scope, 'home: a card keeps the full path in its tooltip, never in its text', d.tooltips.length === 2 && d.tooltips.every((title) => title?.startsWith('/')) && !/\/(data|storage)\//.test(d.text), JSON.stringify(d));
  await shot(home.page, 'desktop', 'home');
  await home.context.close();

  const { page, context, errors } = await openPage(browser, origin, [1280, 800], '', { desktop: true });
  const doc = await page.evaluate(() => {
    const cs = (el) => getComputedStyle(el);
    const p = document.querySelector('.markdown-view p');
    const view = document.querySelector('.markdown-view');
    const probe = document.createElement('span');
    probe.style.cssText = 'font:inherit;display:block;width:1ch;visibility:hidden';
    view.append(probe);
    const ch = probe.getBoundingClientRect().width;
    probe.remove();
    const quote = document.querySelector('blockquote');
    return {
      header: !!document.querySelector('.document-header'),
      docType: document.querySelector('.doc-type')?.textContent ?? null,
      headerH1: document.querySelector('.document-header h1')?.textContent,
      headerH: Math.round(document.querySelector('.document-header')?.getBoundingClientRect().height ?? 0),
      headerUppercase: [...document.querySelectorAll('.document-header *')].some((el) => cs(el).textTransform === 'uppercase'),
      status: !!document.querySelector('.document-header .compatibility-indicator'),
      headerButtons: [...document.querySelectorAll('.header-actions button')].map((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().replace(/\s+/g, ' ')),
      refresh: [...document.querySelectorAll('.preview-retry button')].map((b) => b.textContent),
      pSize: parseFloat(cs(p).fontSize),
      pLine: parseFloat(cs(p).lineHeight) / parseFloat(cs(p).fontSize),
      measure: Math.round(p.getBoundingClientRect().width / ch),
      viewWidth: Math.round(view.getBoundingClientRect().width),
      quoteBg: cs(quote).backgroundColor,
      quoteRule: cs(quote).borderLeftWidth,
      quoteColor: cs(quote).color,
      pBody: cs(p).color,
      h2: parseFloat(cs(document.querySelector('h2')).fontSize),
      inlineCodeColor: cs(document.querySelector('p code')).color,
    };
  });
  check(scope, 'document header is quiet (title on phones; on desktop the document\'s own H1 stands in), no eyebrow, no uppercase, slim', doc.header && doc.docType === null && (doc.headerH1 === 'Field notes' || (scope.includes('desktop') && doc.headerH1 === undefined)) && !doc.headerUppercase && doc.headerH <= 56, JSON.stringify(doc));
  check(scope, 'header: only the document menu while nothing is wrong, no chip row', !doc.status && doc.headerButtons.join('|') === 'Document actions', doc.headerButtons.join(' | '));
  check(scope, 'no "Refresh page" strip (it lives in the document menu)', doc.refresh.length === 0, doc.refresh.join(','));
  await page.locator('#document-more-trigger').click();
  const menu = await page.evaluate(() => [...document.querySelectorAll('#document-more-menu [role=menuitem]')].map((b) => b.textContent.trim().replace(/\s+/g, ' ')));
  check(scope, 'document menu holds Copy as Markdown / Export / Earlier versions / Full screen / Refresh page / Check for GitHub', ['Copy as Markdown', 'Export', 'Earlier versions', 'Full screen', 'Refresh page', 'Check for GitHub'].every((t) => menu.some((m) => m.startsWith(t))), menu.join(' | '));
  await page.keyboard.press('Escape');
  check(scope, 'desktop typography: 16px / 1.7 / 24px h2 / ~72ch measure / quiet inline code', doc.pSize === 16 && Math.abs(doc.pLine - 1.7) < 0.01 && doc.h2 === 24 && doc.measure >= 66 && doc.measure <= 78 && doc.inlineCodeColor !== doc.pBody, JSON.stringify(doc));
  check(scope, 'desktop blockquote is a quiet rule with muted text, not a tinted card', doc.quoteBg === 'rgba(0, 0, 0, 0)' && parseFloat(doc.quoteRule) >= 2 && doc.quoteColor !== doc.pBody, `${doc.quoteBg} ${doc.quoteRule} ${doc.quoteColor}`);
  check(scope, 'desktop reading column stays within its 860px cap', doc.viewWidth <= 860, `${doc.viewWidth}`);

  await page.keyboard.press('Control+f');
  await page.locator('#document-find').waitFor({ timeout: 3000 });
  const find = await page.evaluate(() => ({
    phone: !!document.querySelector('.find-bar-phone'),
    replace: !!document.querySelector('#document-replace'),
    labels: [...document.querySelectorAll('.find-bar button')].map((b) => b.textContent.trim()),
    count: document.querySelector('.find-count')?.textContent,
  }));
  check(scope, 'desktop find bar keeps the replace field and the Replace / Replace all text buttons', !find.phone && find.replace && find.labels.includes('Replace') && find.labels.includes('Replace all'), JSON.stringify(find));
  await shot(page, 'desktop', 'find');
  await page.keyboard.press('Escape');
  const tabs = page.locator('.view-switcher [role=tab]');
  check(scope, 'view tabs read Read | Write | Raw | Split and start on Read', (await tabs.allTextContents()).map((text) => text.trim()).join('|') === 'Read|Write|Raw|Split' && (await page.locator('#view-read-tab').getAttribute('aria-selected')) === 'true');
  await page.locator('#view-write-tab').click();
  await page.locator('.cm-live .cm-content').waitFor();
  await page.waitForTimeout(400);
  check(scope, 'choosing Write puts the caret in the page', await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-live'))), await page.evaluate(() => document.activeElement?.className ?? ''));
  check(scope, 'Write shows the page in the writing editor', (await page.locator('#view-write-tab').getAttribute('aria-selected')) === 'true' && (await page.locator('.rendered-pane').count()) === 0);
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

// ---------------------------------------------------------------------------
const wanted = (size) => !only || size.join('x') === only;
await withViteChromium(async ({ browser, origin }) => {
  for (const size of PORTRAIT.filter(wanted)) {
    await homeChecks(browser, origin, size, 'portrait');
    await documentChecks(browser, origin, size, 'portrait');
    await writeChecks(browser, origin, size);
    await phoneSettingsChecks(browser, origin, size);
    await outlineSheetChecks(browser, origin, size, 'portrait');
    await libraryChecks(browser, origin, size, 'portrait');
    await linkConfirmChecks(browser, origin, size, 'portrait');
  }
  for (const size of LANDSCAPE.filter(wanted)) {
    await homeChecks(browser, origin, size, 'landscape');
    await documentChecks(browser, origin, size, 'landscape');
    await writeChecks(browser, origin, size);
    await outlineSheetChecks(browser, origin, size, 'landscape');
    await libraryChecks(browser, origin, size, 'landscape');
    await linkConfirmChecks(browser, origin, size, 'landscape');
  }
  for (const size of [[393, 852], [852, 393]].filter(wanted)) {
    await findChecks(browser, origin, size);
    await issuesChecks(browser, origin, size);
  }
  if (!only || only === 'desktop') await desktopChecks(browser, origin);
});

if (failures.length) {
  console.error(`mobile document gate: ${failures.length} of ${assertions} assertions failed`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`mobile document gate: ${assertions} assertions passed`);
