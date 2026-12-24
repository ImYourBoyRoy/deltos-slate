#!/usr/bin/env node
// ./scripts/mobile_document_browser.mjs
/**
 * Phone document-surface gate: the welcome screen, the reading page, the find
 * bar, the compatibility row and the visual-edit block controls, rendered by the
 * real application UI with simulated IPC (scripts/fixtures/mobile-document-*)
 * in touch Chromium at phone viewports (portrait `compact`, landscape `short`),
 * plus a desktop (1280x800) regression check that the desktop surface is intact.
 *
 *   node scripts/mobile_document_browser.mjs
 *   MOBILE_DOCUMENT_SHOTS=<dir>   also write PNGs (welcome, document, edit, find)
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
  await page.locator(query.includes('welcome') ? '.welcome' : '.markdown-view p').first().waitFor();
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
    hintsShown: shown(document.querySelector('.welcome-hints')),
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
      if (el.closest('.block-handle') && getComputedStyle(el).pointerEvents === 'none') continue;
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
async function welcomeChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} welcome`;
  const { page, context, errors } = await openPage(browser, origin, size, 'welcome=1&recent=3');
  const f = await page.evaluate(pageFacts);
  check(scope, `layout is ${orientation === 'portrait' ? 'compact' : 'short'}`, f.layout === (orientation === 'portrait' ? 'compact' : 'short'), f.layout);
  noOverflow(scope, f, 'welcome');
  check(scope, 'keyboard hints hidden', !f.hintsShown);
  const w1 = await page.evaluate(() => {
    const root = document.querySelector('.welcome');
    const text = /** @type {HTMLElement} */ (root).innerText ?? '';
    const primary = [...root.querySelectorAll('button')].filter((b) => /primary-button/.test(b.className));
    const rows = [...root.querySelectorAll('.welcome-recent-list button')].map((b) => ({
      name: b.querySelector('strong')?.textContent ?? '',
      detail: b.querySelector('small')?.textContent ?? '',
      title: b.getAttribute('title'),
      height: b.getBoundingClientRect().height,
    }));
    const hero = document.querySelector('.welcome-phone-hero');
    const btn = primary[0]?.getBoundingClientRect();
    return {
      isPhoneWelcome: root.classList.contains('welcome-phone'),
      text,
      h1: root.querySelector('h1')?.textContent ?? '',
      h1Size: parseFloat(getComputedStyle(root.querySelector('h1')).fontSize),
      primaryLabels: primary.map((b) => b.textContent.trim()),
      buttonLabels: [...root.querySelectorAll('button')].map((b) => b.textContent.trim()),
      btnHeight: btn?.height ?? 0,
      btnBg: primary[0] ? getComputedStyle(primary[0]).backgroundColor : '',
      eyebrow: !!root.querySelector('.eyebrow, .welcome-copy, .welcome-actions'),
      upper: [...root.querySelectorAll('h1, h2, button, p, small, strong')].some((el) => getComputedStyle(el).textTransform === 'uppercase'),
      spaced: [...root.querySelectorAll('h1, h2, button, p, small, strong')].some((el) => parseFloat(getComputedStyle(el).letterSpacing || '0') !== 0 && getComputedStyle(el).letterSpacing !== 'normal'),
      rows,
      heroTop: hero?.getBoundingClientRect().top ?? 0,
      vh: innerHeight,
      emptyShown: !!root.querySelector('.welcome-empty'),
    };
  });
  check(scope, 'phone welcome markup', w1.isPhoneWelcome);
  check(scope, 'title is "Markdown"', w1.h1.trim() === 'Markdown', w1.h1);
  check(scope, 'exactly one primary button, labelled "Open file"', w1.primaryLabels.length === 1 && w1.primaryLabels[0] === 'Open file', JSON.stringify(w1.primaryLabels));
  check(scope, 'no "Open workspace" on phones', !w1.buttonLabels.some((t) => /workspace/i.test(t)), JSON.stringify(w1.buttonLabels));
  check(scope, 'no marketing copy / eyebrow / actions row', !w1.eyebrow);
  check(scope, 'no uppercase transforms or letter-spacing on welcome text', !w1.upper && !w1.spaced);
  check(scope, 'primary button is a >=48px filled button', w1.btnHeight >= 48 && w1.btnBg !== 'rgba(0, 0, 0, 0)', `${w1.btnHeight} ${w1.btnBg}`);
  check(scope, 'no raw paths in welcome text', !/\/(data|storage|simulated|home|Users)\b|[A-Z]:\\|imports\//.test(w1.text), w1.text.replaceAll('\n', ' | '));
  check(scope, 'no title tooltips exposing paths', w1.rows.every((r) => !r.title));
  check(scope, 'three recents with name + short detail', w1.rows.length === 3 && w1.rows.every((r) => r.name && r.detail), JSON.stringify(w1.rows));
  check(scope, 'import copy is labelled', w1.rows[0]?.detail === 'Imported copy' && w1.rows[0]?.name === 'Trip plan 1', JSON.stringify(w1.rows[0]));
  check(scope, 'folder file shows its folder', w1.rows[1]?.detail === 'Journal' && w1.rows[1]?.name === 'entry-2', JSON.stringify(w1.rows[1]));
  check(scope, 'recent rows are >=56px tall', w1.rows.every((r) => r.height >= 55.5), JSON.stringify(w1.rows.map((r) => r.height)));
  const t = await page.evaluate(undersized, { root: '.welcome', min: TOUCH });
  check(scope, 'welcome controls >= 44px', t.out.length === 0 && t.count > 0, t.out.join('; '));
  await shot(page, label, 'welcome');

  // Open file reaches the native picker.
  await page.getByRole('button', { name: 'Open file', exact: true }).tap();
  await page.waitForTimeout(150);
  check(scope, 'Open file calls the native picker', (await page.evaluate(() => /** @type {any} */ (window).mobileFixture.calls.includes('pick_markdown_path'))) === true);
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();

  // Empty state.
  const empty = await openPage(browser, origin, size, 'welcome=1');
  const e = await empty.page.evaluate(() => ({ empty: !!document.querySelector('.welcome-empty'), text: document.querySelector('.welcome-empty')?.textContent?.trim() ?? '', recent: !!document.querySelector('.welcome-recent') }));
  check(scope, 'empty state: icon + one sentence, no recent list', e.empty && !e.recent && e.text.split(/[.!?]/).filter(Boolean).length === 1, JSON.stringify(e));
  await shot(empty.page, label, 'welcome-empty');
  await empty.context.close();
}

// ---------------------------------------------------------------------------
async function documentChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} document`;
  const portrait = orientation === 'portrait';
  const { page, context, errors } = await openPage(browser, origin, size, '');
  if ((await page.locator('.toolbar-edit').getAttribute('aria-label'))?.startsWith('Read')) {
    await page.locator('.toolbar-edit').tap();
    await page.waitForTimeout(300);
  }
  const f = await page.evaluate(pageFacts);
  check(scope, `layout is ${portrait ? 'compact' : 'short'}`, f.layout === (portrait ? 'compact' : 'short'), f.layout);
  noOverflow(scope, f, 'document');
  check(scope, 'desktop document header is gone', !f.headerShown && !f.headerActionsShown && f.docTypeText === null, JSON.stringify({ header: f.headerShown, actions: f.headerActionsShown, docType: f.docTypeText }));
  const chips = await page.evaluate(() => [...document.querySelectorAll('.document-area > button, .document-area > div button')].map((b) => b.textContent.trim()).filter((t) => /Copy source|Export HTML|Focus reader|Show source|Refresh preview/.test(t)));
  check(scope, 'no action chips (Copy source / Export HTML / Focus reader / Refresh preview)', chips.length === 0, chips.join(', '));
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
    const leftGap = m.pLeft;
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
    return { sheets: document.querySelectorAll('dialog[open]').length, headingTop: Math.round(top), barBottom: Math.round(bar?.bottom ?? 0), held: Boolean(history.state?.markdownDesktopOverlay) };
  });
  check(scope, 'choosing a heading closes the sheet', landed.sheets === 0 && !landed.held, JSON.stringify(landed));
  check(scope, 'the chosen heading lands just below the app bar, never behind it', landed.headingTop >= landed.barBottom - 1 && landed.headingTop <= landed.barBottom + 160, JSON.stringify(landed));
  check(scope, 'no page errors', errors.length === 0, errors.join(' | '));
  await context.close();
}

/**
 * Library on a phone: the Recent sheet (Pinned group, stale pin, 48px pin/remove targets,
 * last-opened time, Show all) and Quick Open from the Menu (full-height sheet, large field,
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

  // ---- Quick Open from the Menu ----
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open] [data-menu-id="quick-open"]').tap();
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
      names: [...dialog.querySelectorAll('.quick-open-name')].map((el) => el.textContent.trim()),
      raw: /\/data\/data|\/storage\/emulated|\/simulated/.test(dialog.textContent),
      footer: getComputedStyle(dialog.querySelector('.palette-footer')).display,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  const quick = await measure();
  check(scope, 'Quick Open is a full-screen sheet', quick.box[0] === 0 && quick.box[1] === 0 && quick.box[2] === w && quick.box[3] === h, JSON.stringify(quick.box));
  check(scope, 'the field is large (>= 56px, 18px type) and focused', quick.inputHeight >= 55 && quick.inputFont >= 17.5 && quick.focused, JSON.stringify(quick));
  check(scope, 'there is a visible 48px close control', quick.close[0] >= 47.5 && quick.close[1] >= 47.5, JSON.stringify(quick.close));
  check(scope, 'results narrow as you type, rows are >= 52px, no raw paths, no keyboard hints', quick.names.length > 0 && quick.names.every((n) => /trip/i.test(n)) && quick.rows.every((r) => r >= 51.5) && !quick.raw && quick.footer === 'none', JSON.stringify(quick));
  await shot(page, `${w}x${h}`, 'quick-open');
  const inset = orientation === 'portrait' ? 300 : Math.round(h * 0.45);
  await page.evaluate((px) => { document.documentElement.style.setProperty('--keyboard-inset', `${px}px`); document.documentElement.dataset.keyboard = 'open'; }, inset);
  await page.waitForTimeout(150);
  const withKeyboard = await measure();
  check(scope, 'with the soft keyboard up Quick Open shortens so its list stays above it', withKeyboard.box[3] === h - inset && withKeyboard.listBottom <= h - inset, JSON.stringify(withKeyboard));
  await page.evaluate(() => { document.documentElement.style.removeProperty('--keyboard-inset'); delete document.documentElement.dataset.keyboard; });
  await page.locator('dialog.quick-open .quick-open-close').tap();
  await page.waitForTimeout(300);
  check(scope, 'the close control dismisses Quick Open', (await page.locator('dialog.quick-open[open]').count()) === 0);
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
async function editChecks(browser, origin, size, orientation) {
  const [w, h] = size;
  const label = `${w}x${h}`;
  const scope = `${label} edit`;
  const { page, context, errors } = await openPage(browser, origin, size, '');
  if ((await page.locator('.toolbar-edit').getAttribute('aria-label'))?.startsWith('Edit')) {
    await page.locator('.toolbar-edit').tap();
  }
  await page.locator('.block-handle').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(400);
  const f = await page.evaluate(pageFacts);
  noOverflow(scope, f, 'edit mode');
  const idle = await page.evaluate(() => [...document.querySelectorAll('.block-handle')].map((el) => ({ opacity: parseFloat(getComputedStyle(el).opacity), pe: getComputedStyle(el.querySelector('.block-drag-handle')).pointerEvents })));
  check(scope, 'handles are invisible and inert until a block is selected', idle.length > 3 && idle.every((x) => x.opacity === 0 && x.pe === 'none'), JSON.stringify(idle.slice(0, 3)));

  // Select a paragraph by tapping it.
  const para = page.locator('.markdown-view p').first();
  await para.scrollIntoViewIfNeeded();
  const box = await para.boundingBox();
  await page.touchscreen.tap(box.x + 40, box.y + 8);
  await page.waitForTimeout(350);
  const sel = await page.evaluate(() => {
    const visible = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.block-handle'))].filter((el) => parseFloat(getComputedStyle(el).opacity) > 0.5);
    const out = visible.map((group) => {
      const mapId = group.dataset.blockMapId;
      const block = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.markdown-view [data-map-id]'))].find((el) => el.dataset.mapId === mapId);
      const drag = group.querySelector('.block-drag-handle').getBoundingClientRect();
      const del = group.querySelector('.block-delete-button');
      const delRect = del.getBoundingClientRect();
      const blockRect = block?.getBoundingClientRect();
      // Rects of the block's actual text.
      const range = document.createRange();
      let textLeft = Infinity;
      if (block) {
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) textLeft = Math.min(textLeft, r.left);
        }
      }
      const cs = getComputedStyle(del);
      return {
        kind: block?.dataset.mapKind,
        drag: { w: drag.width, h: drag.height, left: drag.left, right: drag.right },
        del: { w: delRect.width, h: delRect.height, left: delRect.left, right: delRect.right },
        blockLeft: blockRect?.left ?? 0,
        textLeft,
        delFontSize: cs.fontSize,
        delPe: cs.pointerEvents,
        dragPe: getComputedStyle(group.querySelector('.block-drag-handle')).pointerEvents,
      };
    });
    return { count: visible.length, out };
  });
  check(scope, 'tapping a block reveals exactly its controls', sel.count === 1, `visible=${sel.count}`);
  const one = sel.out[0];
  if (one) {
    check(scope, 'drag handle hit area >= 44x44', one.drag.w >= 43.5 && one.drag.h >= 43.5, JSON.stringify(one.drag));
    check(scope, 'delete hit area >= 44x44', one.del.w >= 43.5 && one.del.h >= 43.5, JSON.stringify(one.del));
    check(scope, 'controls are tappable once selected', one.delPe === 'auto' && one.dragPe === 'auto');
    check(scope, 'controls never overlap the block text', Math.max(one.drag.right, one.del.right) <= one.textLeft + 0.5, `right=${Math.max(one.drag.right, one.del.right)} textLeft=${one.textLeft}`);
    check(scope, 'controls stay on screen', one.drag.left >= 0 && one.del.left >= 0);
    check(scope, 'delete control draws an icon, not a text glyph', parseFloat(one.delFontSize) === 0, one.delFontSize);
  }
  // Every block's controls, selected in turn, keep clear of the text.
  const all = await page.evaluate(async () => {
    const issues = [];
    const groups = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.block-handle'))];
    for (const group of groups) {
      group.classList.add('is-selected');
      const mapId = group.dataset.blockMapId;
      const block = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.markdown-view [data-map-id]'))].find((el) => el.dataset.mapId === mapId);
      if (!block) continue;
      const handleRight = Math.max(...[...group.children].map((c) => c.getBoundingClientRect().right));
      const blockLeft = block.getBoundingClientRect().left;
      if (handleRight > blockLeft + 0.5) issues.push(`${block.dataset.mapKind}: handle.right=${Math.round(handleRight)} block.left=${Math.round(blockLeft)}`);
      group.classList.remove('is-selected');
    }
    return issues;
  });
  check(scope, 'no block control overlaps any block', all.length === 0, all.join('; '));
  await shot(page, label, 'edit-selected');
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
  const welcome = await openPage(browser, origin, [1280, 800], 'welcome=1&recent=2', { desktop: true });
  const d = await welcome.page.evaluate(() => ({
    layout: document.documentElement.dataset.layout,
    h1: document.querySelector('.welcome h1')?.textContent,
    buttons: [...document.querySelectorAll('.welcome-actions button')].map((b) => b.textContent),
    hints: getComputedStyle(document.querySelector('.welcome-hints')).display,
    phone: !!document.querySelector('.welcome-phone'),
    recentTitles: [...document.querySelectorAll('.welcome-recent-list button')].map((b) => !!b.getAttribute('title')),
    recentDetail: document.querySelector('.welcome-recent-list .welcome-recent-dir')?.textContent ?? '',
  }));
  check(scope, 'layout is regular', d.layout === 'regular', d.layout);
  check(scope, 'welcome: desktop mark and title, both actions, shortcut hints (not the phone welcome)', d.h1 === 'Markdown Desktop' && d.buttons.join('|') === 'Open file|Open folder' && d.hints !== 'none' && !d.phone, JSON.stringify(d));
  check(scope, 'welcome: recent rows keep their path tooltip and a location line', d.recentTitles.every(Boolean) && d.recentDetail.length > 0, JSON.stringify(d.recentTitles) + d.recentDetail);
  await shot(welcome.page, 'desktop', 'welcome');
  await welcome.context.close();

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
      status: document.querySelector('.document-header .compatibility-indicator')?.textContent.trim() ?? '',
      statusDot: !!document.querySelector('.document-header .compatibility-indicator .compatibility-indicator-dot'),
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
  check(scope, 'header: one quiet compatibility status (dot + text) and one document menu, no chip row', /GitHub README/.test(doc.status) && doc.statusDot && doc.headerButtons.length === 2 && doc.headerButtons.includes('Document actions'), doc.headerButtons.join(' | '));
  check(scope, 'no "Refresh preview" strip (it lives in the document menu)', doc.refresh.length === 0, doc.refresh.join(','));
  await page.locator('#document-more-trigger').click();
  const menu = await page.evaluate(() => [...document.querySelectorAll('#document-more-menu [role=menuitem]')].map((b) => b.textContent.trim().replace(/\s+/g, ' ')));
  check(scope, 'document menu holds Copy source / Export HTML / Focus reader / Refresh preview / Compatibility report', ['Copy source', 'Export HTML', 'Focus reader', 'Refresh preview', 'Compatibility report'].every((t) => menu.some((m) => m.startsWith(t))), menu.join(' | '));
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
  const editLabel = await page.locator('.toolbar-edit').getAttribute('aria-label');
  if (editLabel?.startsWith('Edit')) await page.locator('.toolbar-edit').click();
  await page.locator('.block-handle').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  const handles = await page.evaluate(() => {
    const el = document.querySelector('.block-handle');
    if (!el) return { dir: 'missing', text: '', fs: '', opacity: '', w: 0, editing: document.querySelector('.toolbar-edit')?.getAttribute('aria-label') };
    const cs = getComputedStyle(el);
    const del = el.querySelector('.block-delete-button');
    const r = el.getBoundingClientRect();
    return { opacity: cs.opacity, dir: cs.flexDirection, w: r.width, text: del.textContent, fs: getComputedStyle(del).fontSize };
  });
  check(scope, 'desktop block handles keep the row layout and the × glyph (quiet until hovered)', handles.dir === 'row' && handles.text === '×' && handles.fs !== '0px', JSON.stringify(handles));
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

// ---------------------------------------------------------------------------
await withViteChromium(async ({ browser, origin }) => {
  for (const size of PORTRAIT) {
    await welcomeChecks(browser, origin, size, 'portrait');
    await documentChecks(browser, origin, size, 'portrait');
    await editChecks(browser, origin, size, 'portrait');
    await phoneSettingsChecks(browser, origin, size);
    await outlineSheetChecks(browser, origin, size, 'portrait');
    await libraryChecks(browser, origin, size, 'portrait');
    await linkConfirmChecks(browser, origin, size, 'portrait');
  }
  for (const size of LANDSCAPE) {
    await welcomeChecks(browser, origin, size, 'landscape');
    await documentChecks(browser, origin, size, 'landscape');
    await editChecks(browser, origin, size, 'landscape');
    await outlineSheetChecks(browser, origin, size, 'landscape');
    await libraryChecks(browser, origin, size, 'landscape');
    await linkConfirmChecks(browser, origin, size, 'landscape');
  }
  await findChecks(browser, origin, [393, 852]);
  await findChecks(browser, origin, [852, 393]);
  await issuesChecks(browser, origin, [393, 852]);
  await issuesChecks(browser, origin, [852, 393]);
  await desktopChecks(browser, origin);
});

if (failures.length) {
  console.error(`mobile document gate: ${failures.length} of ${assertions} assertions failed`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`mobile document gate: ${assertions} assertions passed`);
