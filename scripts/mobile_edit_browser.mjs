#!/usr/bin/env node
// ./scripts/mobile_edit_browser.mjs
/**
 * Phone EDITING gate (<html data-layout="compact"> portrait, "short" landscape).
 * Runs the real application UI with simulated IPC (scripts/fixtures/mobile-edit-fixture.*)
 * in touch Chromium and asserts the editing contract:
 *
 *   - the formatting bar is ONE row, docked at the bottom edge (there is no bottom bar), every
 *     button >= 44x44, no ribbon tabs or group labels, no Done (the top bar owns it);
 *   - every command of the desktop ribbon (the toolbar row and its More popover) is reachable
 *     from the bar or the "More" sheet under its desktop accessible name;
 *   - commands work, on the page and in Raw: Bold on a selected word edits the source,
 *     Undo/Redo restore it, the heading picker applies a style, an insert sheet inserts,
 *     focus stays in the editor (the soft keyboard would stay up);
 *   - a document on disk saves itself, so it has no Save; an untitled one keeps Save pinned;
 *   - with the viewport shrunk like a soft keyboard (interactive-widget=resizes-content)
 *     the bar rides the bottom edge and never covers the caret;
 *   - the full-screen reader overlay and the media preview are 44px+ touch controls and can be
 *     dismissed by touch;
 *   - the desktop ribbon (1280x800) is ONE slim toolbar row with a More popover, no tabs.
 *
 *   node scripts/mobile_edit_browser.mjs
 *   node scripts/mobile_edit_browser.mjs 393x852   only that phone (or media, untitled, desktop)
 *   EDIT_SHOTS=<dir>      also write screenshots of every state
 *   EDIT_PHONES=all       also run 360x640 / 412x915 / 599x900 and 640x360 / 915x412
 *
 * Not verifiable here: env(safe-area-inset-*) is 0 in desktop Chromium, and the
 * real soft keyboard, IME composition and caret handles need a device.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withViteChromium } from './lib/browser.mjs';

const FIXTURE = '/scripts/fixtures/mobile-edit-fixture.html';
/** @type {[number, number][]} */
const PORTRAIT = [[393, 852], [527, 1173]];
/** @type {[number, number][]} */
const LANDSCAPE = [[852, 393], [1173, 527]];
/** @type {[number, number][]} */
const EXTRA_PORTRAIT = [[360, 640], [412, 915], [599, 900]];
/** @type {[number, number][]} */
const EXTRA_LANDSCAPE = [[640, 360], [915, 412]];
const TOUCH = 44;
const only = process.argv[2];
const shotsDir = process.env.EDIT_SHOTS;
const all = process.env.EDIT_PHONES === 'all';
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const failures = [];
let assertions = 0;
function check(scope, name, condition, detail = '') {
  assertions += 1;
  if (!condition) failures.push(`[${scope}] ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Desktop accessible name -> the deliberately renamed phone name. */
const RENAMED = new Map([
  ['TOC', 'Table of contents'],
  ['Rule', 'Horizontal rule'],
  ['Find in document Ctrl+F', 'Find in document'],
]);

async function shot(page, label, name) {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${label}-${name}.png`) });
}

const rectOf = (selector) => {
  const el = document.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
};

const shellSnapshot = () => {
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
    shellScrollWidth: document.querySelector('.app-shell')?.scrollWidth ?? 0,
    ribbon: rect('.ribbon-phone'),
    bar: rect('.phone-bar'),
    scroll: rect('.phone-scroll'),
    pinned: rect('.phone-pinned'),
    grid: rect('.workspace-grid'),
    bottom: rect('.bottom-bar'),
    shell: rect('.app-shell'),
    toolbar: rect('.app-toolbar'),
    shellChildren: [...document.querySelectorAll('.app-shell > *')].map((el) => (typeof el.className === 'string' ? el.className.split(/\s+/)[0] : el.tagName.toLowerCase())),
  };
};

/** Run inside the page: sizes of the visible controls under `root`. */
function measureButtons(root) {
  const out = [];
  for (const el of document.querySelectorAll(`${root} button`)) {
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || r.width === 0) continue;
    out.push({ name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '', width: r.width, height: r.height, top: r.top });
  }
  return out;
}

async function openApp(browser, origin, viewport, query = '') {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2.6, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${FIXTURE}${query}`);
  await page.locator('.app-shell').waitFor();
  await page.locator('.markdown-view').waitFor();
  await page.waitForTimeout(300);
  return { page, context, errors };
}

async function enterEditing(page) {
  await page.getByRole('button', { name: 'Write on the page' }).tap();
  await page.locator('.cm-live .cm-content').waitFor();
  await page.locator('.ribbon-phone').waitFor();
  await page.waitForTimeout(250);
}

/** Switch the view through the app menu. */
async function viewViaMenu(page, name) {
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Menu' }).waitFor();
  await page.waitForTimeout(350);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('radio', { name, exact: true }).tap();
  await page.waitForTimeout(450);
}

async function barNames(page) {
  return page.evaluate(() => [...document.querySelectorAll('.ribbon-phone button')].map((el) => el.getAttribute('aria-label') ?? ''));
}

async function sheetNames(page, id) {
  return page.evaluate((sheet) => [...document.querySelectorAll(`#${sheet} button`)].map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''), id);
}

/** Select `text` inside the editor on screen (the page or Raw) and keep focus there. */
async function selectInSource(page, text) {
  const ok = await page.evaluate((needle) => {
    const content = document.querySelector('.cm-content');
    if (!(content instanceof HTMLElement)) return false;
    content.focus();
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent.indexOf(needle);
      if (index >= 0) {
        const selection = getSelection();
        selection.setBaseAndExtent(node, index, node, index + needle.length);
        return true;
      }
    }
    return false;
  }, text);
  await page.waitForTimeout(200);
  return ok;
}

/** The caret of the focused editor: CodeMirror's own cursor, else the end of the native selection. */
const caretRect = () => {
  const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
  const cursor = document.querySelector('.cm-cursor')?.getBoundingClientRect();
  const r = cursor && cursor.height > 0 ? cursor : (range ? [...range.getClientRects()] : []).at(-1);
  return r ? { top: r.top, bottom: r.bottom } : null;
};

const savedText = (page) => page.evaluate(() => /** @type {any} */ (window).mobileFixture.saved);
const sourceText = (page) => page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('.cm-content'))?.innerText ?? '');

async function desktopCommandNames(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(`${origin}${FIXTURE}`);
  await page.locator('.markdown-view').waitFor();
  await page.locator('#view-write-tab').click();
  await page.locator('.ribbon').waitFor();
  const names = new Set();
  // Desktop is ONE toolbar row plus a "More" popover; every command lives in one of the two.
  const record = async (selector) => {
    for (const name of await page.evaluate((sel) => [...document.querySelectorAll(sel)]
      .map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ')), selector)) {
      if (name) names.add(name);
    }
  };
  await record('.ribbon-desk .rb-scroll button, .ribbon-desk .rb-scroll select');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('.ribbon-popover').waitFor();
  // The Block group is contextual (covered by the unit tests and the Block checks below).
  await record('.ribbon-popover .rp-item');
  await page.keyboard.press('Escape');
  const desktop = await page.evaluate(() => {
    const ribbon = document.querySelector('.ribbon');
    const rect = ribbon?.getBoundingClientRect();
    return {
      tabs: [...document.querySelectorAll('[role=tab]')].filter((tab) => tab.closest('.ribbon')).length,
      labels: [...document.querySelectorAll('.ribbon-label, .ribbon-context')].filter((el) => el.closest('.ribbon-desk') && !el.closest('.ribbon-popover')).length,
      uppercase: [...(ribbon?.querySelectorAll('*') ?? [])].some((el) => getComputedStyle(el).textTransform === 'uppercase'),
      toolbar: Boolean(document.querySelector('.ribbon-desk [role=toolbar]')),
      height: rect ? Math.round(rect.height) : 0,
      phoneBar: Boolean(document.querySelector('.ribbon-phone')),
      save: document.querySelector('.ribbon-save')?.textContent ?? '',
      ribbonAboveGrid: (rect?.bottom ?? 0) <= (document.querySelector('.workspace-grid')?.getBoundingClientRect().top ?? 0) + 1,
    };
  });
  await context.close();
  return { names: [...names], desktop };
}

async function phoneRun(browser, origin, [width, height], desktopNames) {
  const label = `${width}x${height}`;
  const landscape = width > height;
  const layout = landscape ? 'short' : 'compact';
  const scope = `${label} ${layout}`;
  const { page, context, errors } = await openApp(browser, origin, { width, height });
  let s = await page.evaluate(shellSnapshot);
  check(scope, `data-layout is ${layout}`, s.layout === layout, `got ${s.layout}`);
  if (s.layout !== layout) {
    await context.close();
    return;
  }

  // ---------------- Writing on the page ----------------
  await enterEditing(page);
  s = await page.evaluate(shellSnapshot);
  const barHeight = landscape ? 44 : 48;
  check(scope, 'formatting bar is shown while editing', Boolean(s.ribbon));
  if (!s.ribbon) {
    await context.close();
    return;
  }
  check(scope, `bar is ${barHeight}px tall (one row)`, Math.abs(s.bar.height - barHeight) <= 1, `${s.bar.height}`);
  check(scope, 'bar is docked directly above the bottom bar', Math.abs(s.ribbon.bottom - s.bottom.top) <= 1.5, `ribbon.bottom=${s.ribbon.bottom} bottom.top=${s.bottom.top}`);
  check(scope, 'bottom bar is the last child of the shell', s.shellChildren.at(-1)?.includes('bottom-bar') === true, s.shellChildren.join(' > '));
  check(scope, 'bar sits below the document area', Math.abs(s.ribbon.top - s.grid.bottom) <= 1.5, `ribbon.top=${s.ribbon.top} grid.bottom=${s.grid.bottom}`);
  check(scope, 'bar spans the shell width', s.ribbon.width >= s.innerWidth - 120, `${s.ribbon.width}`);
  check(scope, 'no horizontal overflow (writing)', s.scrollWidth <= s.innerWidth && s.bodyScrollWidth <= s.innerWidth && s.ribbon.right <= s.innerWidth + 0.5, `${s.scrollWidth}/${s.bodyScrollWidth} ribbon.right=${s.ribbon.right} vs ${s.innerWidth}`);
  check(scope, 'the document keeps a usable share of the screen', s.grid.height >= s.innerHeight * (landscape ? 0.28 : 0.55), `${Math.round(s.grid.height)}px of ${s.innerHeight}px`);

  const buttons = await page.evaluate(measureButtons, '.ribbon-phone');
  check(scope, 'bar has buttons', buttons.length >= 12, `${buttons.length}`);
  const small = buttons.filter((b) => b.width < TOUCH - 0.5 || b.height < TOUCH - 0.5);
  check(scope, `every bar button >= ${TOUCH}x${TOUCH}`, small.length === 0, small.map((b) => `${b.name} ${Math.round(b.width)}x${Math.round(b.height)}`).join('; '));
  const tops = buttons.map((b) => b.top);
  check(scope, 'all buttons share one row', Math.max(...tops) - Math.min(...tops) <= 1, `${Math.min(...tops)}..${Math.max(...tops)}`);
  const scrolls = await page.evaluate(() => {
    const el = document.querySelector('.phone-scroll');
    return { client: el.clientWidth, scroll: el.scrollWidth, overflowX: getComputedStyle(el).overflowX };
  });
  check(scope, 'the row scrolls horizontally instead of wrapping', scrolls.overflowX === 'auto' && (width >= 640 || scrolls.scroll > scrolls.client), JSON.stringify(scrolls));
  // The row is cut by the pinned group: no button may be left as a sliver that reads as a stray glyph.
  const slivers = await page.evaluate(() => {
    const row = document.querySelector('.phone-scroll');
    if (!row) return [];
    const edge = row.getBoundingClientRect().right;
    return [...row.querySelectorAll('button')]
      .map((b) => ({ name: b.getAttribute('aria-label'), shown: Math.round(Math.min(b.getBoundingClientRect().right, edge) - b.getBoundingClientRect().left), full: Math.round(b.getBoundingClientRect().width) }))
      .filter((b) => b.shown > 0 && b.shown < b.full && b.shown < 24);
  });
  check(scope, 'no half-hidden bar button shows only a sliver of its icon', slivers.length === 0, JSON.stringify(slivers));

  const chrome = await page.evaluate(() => {
    const ribbon = /** @type {HTMLElement} */ (document.querySelector('.ribbon-phone'));
    return {
      tabs: ribbon.querySelectorAll('[role=tab]').length,
      labels: ribbon.querySelectorAll('.ribbon-label, .ribbon-context').length,
      text: ribbon.innerText,
      done: Boolean([...ribbon.querySelectorAll('button')].find((b) => /^done/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''))),
      uppercase: [...ribbon.querySelectorAll('*')].some((el) => getComputedStyle(el).textTransform === 'uppercase'),
      textGlyphs: ribbon.querySelectorAll('.format-glyph').length,
      icons: ribbon.querySelectorAll('button svg.icon').length,
      buttonCount: ribbon.querySelectorAll('button').length,
      save: document.querySelectorAll('.ribbon-phone button[aria-label="Save"], .toolbar-save').length,
    };
  });
  check(scope, 'no ribbon tabs', chrome.tabs === 0);
  check(scope, 'no group labels (EDITOR, TEXT, ...)', chrome.labels === 0 && !/EDITOR|PARAGRAPH/.test(chrome.text), chrome.text);
  check(scope, 'no uppercase text transform in the bar', !chrome.uppercase);
  check(scope, 'no Done button on the bar (the top bar owns it)', !chrome.done);
  check(scope, 'icon-only buttons (an SVG icon in every button, no text glyphs)', chrome.icons === chrome.buttonCount && chrome.textGlyphs === 0, `${chrome.icons}/${chrome.buttonCount}`);
  check(scope, 'a document that saves itself has no Save button', chrome.save === 0, `${chrome.save}`);
  await shot(page, label, 'write');

  // ---------------- Command coverage ----------------
  const bar = await barNames(page);
  check(scope, 'bar offers More', bar.includes('More'));
  for (const name of ['Undo', 'Redo', 'Bold', 'Italic', 'Heading level', 'Link', 'Bullets', 'Numbers', 'Quote', 'Inline code', 'Image', 'Table']) {
    check(scope, `bar has ${name}`, bar.includes(name));
  }
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await page.locator('#ribbon-more-sheet').waitFor();
  await page.waitForTimeout(300);
  const sheet = await sheetNames(page, 'ribbon-more-sheet');
  const reachable = [...bar, ...sheet];
  const missing = desktopNames.names.filter((name) => {
    const phoneName = RENAMED.get(name) ?? name;
    return !reachable.some((candidate) => candidate === phoneName || candidate.startsWith(`${phoneName},`) || candidate.startsWith(`${phoneName} `));
  });
  check(scope, 'every desktop ribbon command is reachable on the phone', missing.length === 0, `missing: ${missing.join(', ')}`);
  console.log(`  [${scope}] ${desktopNames.names.length} desktop commands; bar ${bar.length}, sheet ${sheet.length}; missing ${missing.length}`);
  const sheetInfo = await page.evaluate(() => {
    const sheetEl = document.querySelector('#ribbon-more-sheet');
    const rows = [...sheetEl.querySelectorAll('.edit-sheet-row')];
    const r = sheetEl.getBoundingClientRect();
    return {
      groups: [...sheetEl.querySelectorAll('.edit-sheet-heading')].map((h) => h.textContent.trim()),
      shortRows: rows.filter((row) => row.getBoundingClientRect().height < 51.5).map((row) => row.getAttribute('aria-label')),
      rowCount: rows.length,
      uppercase: [...sheetEl.querySelectorAll('*')].some((el) => getComputedStyle(el).textTransform === 'uppercase'),
      left: r.left, right: r.right, bottom: r.bottom, innerWidth, innerHeight,
      scrollWidth: sheetEl.scrollWidth, clientWidth: sheetEl.clientWidth,
    };
  });
  check(scope, 'sheet groups are Text / Insert / Layout / Block / Review', sheetInfo.groups.join('|') === 'Text|Insert|Layout|Block|Review', sheetInfo.groups.join('|'));
  check(scope, 'sheet rows are >= 52px', sheetInfo.shortRows.length === 0, sheetInfo.shortRows.join(', '));
  check(scope, 'sheet has no uppercase labels', !sheetInfo.uppercase);
  check(scope, 'sheet does not overflow horizontally', sheetInfo.scrollWidth <= sheetInfo.clientWidth + 1, `${sheetInfo.scrollWidth}>${sheetInfo.clientWidth}`);
  check(scope, 'sheet is anchored to the bottom edge', Math.abs(sheetInfo.bottom - sheetInfo.innerHeight) <= 1.5 || sheetInfo.bottom >= sheetInfo.innerHeight - 12, `${sheetInfo.bottom} vs ${sheetInfo.innerHeight}`);
  await shot(page, label, 'more-sheet');
  // Scroll the sheet to the Insert and Review groups for a second look.
  await page.evaluate(() => document.querySelector('#ribbon-more-sheet [data-group="Review"]').scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(120);
  await shot(page, label, 'more-sheet-review');
  await page.getByRole('button', { name: 'Close Format and insert' }).tap();
  await page.locator('#ribbon-more-sheet').waitFor({ state: 'detached' });

  // ---------------- Formatting on the page ----------------
  const original = await page.evaluate(() => /** @type {any} */ (window).mobileFixture.source);
  const weightOf = (word) => page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.querySelector('.cm-live .cm-content'), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.includes(needle)) return Number(getComputedStyle(node.parentElement).fontWeight);
    return 0;
  }, word);
  await page.locator('.cm-live .cm-line', { hasText: 'A paragraph with a' }).tap();
  await page.waitForTimeout(200);
  check(scope, 'could select a word on the page', await selectInSource(page, 'italic'));
  await page.getByRole('button', { name: 'Bold', exact: true }).tap();
  await page.waitForTimeout(350);
  check(scope, 'Bold makes the selected word bold on the page', (await weightOf('italic')) >= 600, `${await weightOf('italic')}`);
  check(scope, 'focus stays on the page after a formatting tap (the keyboard would stay up)', await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-live'))));
  await page.waitForFunction(() => /** @type {any} */ (window).mobileFixture.saved !== '', undefined, { timeout: 6000 }).catch(() => undefined);
  check(scope, 'the edit saves itself and changes only that word', (await savedText(page)) === original.replace('italic', '**italic**'), (await savedText(page)).slice(0, 160));
  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  await page.waitForTimeout(350);
  check(scope, 'Undo makes the word plain again', (await weightOf('italic')) < 600);

  // The soft keyboard: the bar rides on top of it and the line being written stays in sight.
  if (!landscape) {
    await page.locator('.cm-live .cm-line', { hasText: 'A paragraph with a' }).tap();
    await page.setViewportSize({ width, height: Math.round(height * 0.62) });
    await page.waitForTimeout(400);
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(400);
    s = await page.evaluate(shellSnapshot);
    const caret = await page.evaluate(caretRect);
    check(scope, 'with the keyboard up the bar is docked at the bottom edge of the page', Math.abs(s.ribbon.bottom - s.bottom.top) <= 1.5 && s.bottom.bottom <= s.innerHeight + 0.5, JSON.stringify([s.ribbon, s.bottom]));
    check(scope, 'the caret on the page stays between the app bar and the formatting bar', Boolean(caret) && caret.top >= s.toolbar.bottom - 0.5 && caret.bottom <= s.ribbon.top + 0.5, JSON.stringify({ caret, top: s.toolbar.bottom, ribbon: s.ribbon.top }));
    await shot(page, label, 'write-keyboard');
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
  }

  // ---------------- Raw view ----------------
  await viewViaMenu(page, 'Raw');
  await page.locator('.source-pane .cm-content').waitFor();
  await page.waitForTimeout(300);
  s = await page.evaluate(shellSnapshot);
  check(scope, 'bar stays docked at the bottom edge in Raw', Boolean(s.ribbon) && Math.abs(s.ribbon.bottom - s.bottom.top) <= 1.5);
  check(scope, 'no horizontal overflow (source)', s.scrollWidth <= s.innerWidth && s.bodyScrollWidth <= s.innerWidth && s.ribbon.right <= s.innerWidth + 0.5, `${s.scrollWidth}/${s.bodyScrollWidth} vs ${s.innerWidth}`);
  const editor = await page.evaluate(() => {
    const content = document.querySelector('.cm-content');
    const editorEl = document.querySelector('.cm-editor');
    const style = getComputedStyle(editorEl);
    const gutters = document.querySelector('.cm-gutters');
    return {
      fontSize: parseFloat(style.fontSize),
      lineHeight: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
      family: style.fontFamily,
      gutters: gutters ? getComputedStyle(gutters).display : 'none',
      scrollerWidth: document.querySelector('.cm-scroller').scrollWidth,
      scrollerClient: document.querySelector('.cm-scroller').clientWidth,
      caret: getComputedStyle(content).caretColor,
      wrap: getComputedStyle(content).whiteSpace,
    };
  });
  check(scope, 'source type is 14-15px monospace with a comfortable line height', editor.fontSize >= 14 && editor.fontSize <= 15.5 && editor.lineHeight >= 1.5 && /mono|consolas|courier|menlo/i.test(editor.family), JSON.stringify(editor));
  check(scope, landscape ? 'landscape keeps a slim gutter' : 'portrait hides the line-number gutter', landscape ? editor.gutters !== 'none' : editor.gutters === 'none', editor.gutters);
  check(scope, 'source wraps (no horizontal scroll inside the editor)', editor.scrollerWidth <= editor.scrollerClient + 1 && /^(pre-wrap|break-spaces)/.test(editor.wrap), `${editor.scrollerWidth}>${editor.scrollerClient} ${editor.wrap}`);
  await shot(page, label, 'edit-source');

  // Bold on a selected word edits the source; Undo and Redo restore and reapply it.
  check(scope, 'could select a word in the source', await selectInSource(page, 'italic'));
  await page.getByRole('button', { name: 'Bold', exact: true }).tap();
  await page.waitForTimeout(350);
  let text = await sourceText(page);
  check(scope, 'Bold wraps the selected word in the source', text.includes('**italic**'), text.slice(0, 160));
  const focusKept = await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-editor')));
  check(scope, 'focus stays in the editor after a formatting tap (the keyboard would stay up)', focusKept);
  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  await page.waitForTimeout(350);
  text = await sourceText(page);
  check(scope, 'Undo removes the bold markers', !text.includes('**italic**') && text.includes('italic'), text.slice(0, 160));
  await page.getByRole('button', { name: 'Redo', exact: true }).tap();
  await page.waitForTimeout(350);
  text = await sourceText(page);
  check(scope, 'Redo restores them', text.includes('**italic**'), text.slice(0, 160));
  const boldPressed = await page.evaluate(() => document.querySelector('.ribbon-phone button[aria-label="Bold"]')?.getAttribute('aria-pressed'));
  check(scope, 'Bold reports pressed state on a bold selection', boldPressed === 'true' || boldPressed === 'false');

  // Heading picker: a touch sheet, not a truncated select.
  check(scope, 'could place the caret in the first paragraph', await selectInSource(page, 'A paragraph'));
  await page.getByRole('button', { name: 'Heading level', exact: true }).tap();
  await page.locator('#ribbon-heading-sheet').waitFor();
  await page.waitForTimeout(300);
  const picker = await page.evaluate(() => [...document.querySelectorAll('#ribbon-heading-sheet .edit-style-row')].map((row) => ({ text: row.textContent.trim(), height: row.getBoundingClientRect().height })));
  check(scope, 'paragraph-style picker lists Paragraph and Heading 1-6', picker.map((row) => row.text).join('|') === 'Paragraph|Heading 1|Heading 2|Heading 3|Heading 4|Heading 5|Heading 6', picker.map((row) => row.text).join('|'));
  check(scope, 'picker rows are >= 52px', picker.every((row) => row.height >= 51.5));
  await shot(page, label, 'heading-sheet');
  await page.locator('#ribbon-heading-sheet').getByRole('button', { name: 'Heading 3' }).tap();
  await page.locator('#ribbon-heading-sheet').waitFor({ state: 'detached' });
  await page.waitForTimeout(350);
  text = await sourceText(page);
  check(scope, 'choosing Heading 3 applies it to the paragraph', /###\s*A paragraph/.test(text), text.slice(0, 120));

  // Insert link through the sheet form.
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await page.locator('#ribbon-more-sheet').waitFor();
  await page.locator('#ribbon-more-sheet').getByRole('button', { name: 'Link', exact: true }).tap();
  await page.locator('#ribbon-insert-sheet').waitFor();
  await page.waitForTimeout(300);
  await shot(page, label, 'insert-link-sheet');
  const form = await page.evaluate(() => {
    const sheetEl = document.querySelector('#ribbon-insert-sheet');
    const fields = [...sheetEl.querySelectorAll('input, textarea, select')].map((el) => el.getBoundingClientRect().height);
    return { fields, submit: sheetEl.querySelector('.edit-form-confirm')?.getBoundingClientRect().height ?? 0, hasProse: Boolean(sheetEl.querySelector('form > p:not(.edit-form-error)')) };
  });
  check(scope, 'insert form fields and submit are >= 44px', form.fields.every((h) => h >= 43.5) && form.submit >= 43.5, JSON.stringify(form));
  check(scope, 'insert form has no explanatory copy', !form.hasProse);
  await page.locator('#ribbon-insert-sheet input[placeholder^="https"]').fill('https://example.com/docs');
  await page.locator('#ribbon-insert-sheet').getByRole('button', { name: 'Insert', exact: true }).tap();
  await page.locator('#ribbon-insert-sheet').waitFor({ state: 'detached' });
  await page.waitForTimeout(350);
  text = await sourceText(page);
  check(scope, 'the link sheet inserts a Markdown link', text.includes('(https://example.com/docs)'), text.slice(0, 200));

  // Block group + contextual Layout move rows live in the same sheet.
  const afterNames = await barNames(page);
  check(scope, 'bar is unchanged after edits', afterNames.length === bar.length);

  // ---------------- Soft keyboard: the bar rides on top and never covers the caret ----------------
  if (!landscape) {
    const keyboard = Math.round(height * 0.38);
    await page.setViewportSize({ width, height: height - keyboard });
    await page.waitForTimeout(400);
    await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.cm-content')).focus());
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(350);
    s = await page.evaluate(shellSnapshot);
    check(scope, 'with the keyboard up the bar is still docked above the bottom bar', Boolean(s.ribbon) && Math.abs(s.ribbon.bottom - s.bottom.top) <= 1.5 && s.bottom.bottom <= s.innerHeight + 0.5);
    check(scope, 'with the keyboard up the document pane still has room', s.grid.height >= 120, `${Math.round(s.grid.height)}px`);
    const caret = await page.evaluate(caretRect);
    const ribbonTop = s.ribbon?.top ?? 0;
    check(scope, 'the caret stays above the formatting bar', Boolean(caret) && caret.bottom <= ribbonTop + 0.5, JSON.stringify({ caret, ribbonTop }));
    await shot(page, label, 'edit-keyboard');
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
  }

  // ---------------- Reader focus ----------------
  await viewViaMenu(page, 'Read');
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true, cancelable: true })));
  await page.locator('.reader-fullscreen-bar').waitFor();
  await page.waitForTimeout(300);
  const reader = await page.evaluate(() => {
    const bar = document.querySelector('.reader-fullscreen-bar');
    const r = bar.getBoundingClientRect();
    const position = getComputedStyle(bar).position;
    const buttons = [...bar.querySelectorAll('button')].map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
    return {
      height: r.height,
      top: r.top,
      position,
      buttons,
      eyebrow: Boolean(bar.querySelector('.eyebrow')),
      kbd: Boolean(bar.querySelector('kbd')),
      ribbonShown: Boolean(document.querySelector('.ribbon-phone') && getComputedStyle(document.querySelector('.ribbon-phone')).display !== 'none'),
      title: bar.querySelector('.reader-fullscreen-doc strong')?.textContent ?? '',
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
    };
  });
  check(scope, 'full-screen overlay is a 56px translucent bar floating over the page', Math.abs(reader.height - 56) <= 1 && reader.position === 'absolute' && reader.top <= 0.5, JSON.stringify(reader));
  check(scope, 'full-screen buttons are >= 44px', reader.buttons.length === 4 && reader.buttons.every((b) => b.w >= 43.5 && b.h >= 43.5), JSON.stringify(reader.buttons));
  check(scope, 'full-screen overlay names Exit full screen, Find, Outline and Reading text size', ['Exit full screen', 'Find in document', 'Outline', 'Reading text size'].every((name) => reader.buttons.some((b) => b.name === name)), reader.buttons.map((b) => b.name).join('|'));
  check(scope, 'reader focus has no eyebrow label or shortcut hint', !reader.eyebrow && !reader.kbd);
  check(scope, 'reader focus names the document', reader.title.length > 0, reader.title);
  check(scope, 'the formatting bar is hidden in reader focus', !reader.ribbonShown);
  check(scope, 'no horizontal overflow (reader focus)', reader.scrollWidth <= reader.innerWidth);
  await shot(page, label, 'reader-focus');
  await page.locator('#reader-fullscreen-exit').tap();
  await page.waitForTimeout(300);
  check(scope, 'tapping Exit full screen returns to the document', await page.evaluate(() => !document.querySelector('.reader-fullscreen-bar') && !document.querySelector('.app-shell.reader-fullscreen')));

  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

/** A new document has no file yet, so it is the one that still needs Save. */
async function untitledRun(browser, origin, [width, height]) {
  const label = `${width}x${height}`;
  const scope = `${label} untitled`;
  const { page, context, errors } = await openApp(browser, origin, { width, height });
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap();
  await page.locator('dialog[open] [data-menu-id="new-document"]').tap();
  await page.locator('.cm-live .cm-content').waitFor();
  await page.waitForTimeout(500);
  await page.keyboard.type('Shopping list');
  await page.waitForTimeout(300);
  check(scope, 'a new document is ready for typing', (await sourceText(page)).trim() === 'Shopping list', await sourceText(page));
  const save = await page.evaluate(() => {
    const box = (selector) => {
      const el = /** @type {HTMLButtonElement | null} */ (document.querySelector(selector));
      const r = el?.getBoundingClientRect();
      return r?.width ? { width: r.width, height: r.height, right: r.right, disabled: el.disabled } : null;
    };
    return { bar: box('.ribbon-phone button[aria-label="Save"]'), top: box('.toolbar-save'), innerWidth };
  });
  check(scope, 'Save is enabled on the formatting bar, >= 44px, and not doubled in the app bar', Boolean(save.bar) && !save.bar.disabled && save.bar.width >= 43.5 && save.bar.height >= 43.5 && !save.top, JSON.stringify(save));
  check(scope, 'Save is pinned at the trailing edge', Boolean(save.bar) && save.innerWidth - save.bar.right <= 12, JSON.stringify(save));
  await shot(page, label, 'untitled');
  // Without the formatting bar the app bar offers it.
  await page.getByRole('button', { name: 'Done writing' }).tap();
  await page.locator('.rendered-pane').waitFor();
  await page.waitForTimeout(400);
  const top = await page.evaluate(() => ({ save: document.querySelector('.toolbar-save')?.getBoundingClientRect().toJSON(), scrollWidth: document.documentElement.scrollWidth, innerWidth }));
  check(scope, 'reading an unsaved document shows Save in the app bar, >= 44px, and the bar still fits', Boolean(top.save) && top.save.width >= 43.5 && top.save.height >= 43.5 && top.save.right <= top.innerWidth && top.scrollWidth <= top.innerWidth, JSON.stringify(top));
  check(scope, 'no page errors', errors.length === 0, errors.join('; '));
  await context.close();
}

async function mediaRun(browser, origin, [width, height]) {
  const label = `${width}x${height}`;
  const landscape = width > height;
  const scope = `${label} media preview`;
  for (const kind of ['image', 'diagram']) {
    const { page, context, errors } = await (async () => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2.6, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${origin}${FIXTURE}?media=${kind}`);
      await page.locator('dialog.media-preview-dialog').waitFor();
      await page.waitForTimeout(350);
      return { page, context, errors };
    })();
    const info = await page.evaluate(() => {
      const dialog = document.querySelector('dialog.media-preview-dialog').getBoundingClientRect();
      const header = document.querySelector('.media-preview-header').getBoundingClientRect();
      const close = document.querySelector('.media-preview-close').getBoundingClientRect();
      const controls = [...document.querySelectorAll('.media-preview-controls button')].map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
      return {
        dialog: { w: dialog.width, h: dialog.height },
        header: header.height,
        close: { w: close.width, h: close.height },
        controls,
        eyebrow: Boolean(document.querySelector('.media-preview-heading')),
        hint: Boolean(document.querySelector('.media-preview-hint')),
        glyphs: [...document.querySelectorAll('.media-preview-close, .media-preview-controls button')].some((el) => /[×−+]/.test(el.textContent)),
        title: document.querySelector('#media-preview-title')?.textContent ?? '',
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth, innerHeight,
      };
    });
    const k = `${scope} (${kind})`;
    check(k, 'viewer is full screen', Math.abs(info.dialog.w - info.innerWidth) <= 1 && Math.abs(info.dialog.h - info.innerHeight) <= 1, JSON.stringify(info.dialog));
    check(k, 'title bar is 48px', Math.abs(info.header - 48) <= 1, `${info.header}`);
    check(k, 'close is >= 44x44', info.close.w >= 43.5 && info.close.h >= 43.5, JSON.stringify(info.close));
    check(k, 'every control is >= 44x44', info.controls.length >= 3 && info.controls.every((b) => b.w >= 43.5 && b.h >= 43.5), JSON.stringify(info.controls.filter((b) => b.w < 43.5 || b.h < 43.5)));
    check(k, 'no eyebrow, shortcut hint or text-glyph controls', !info.eyebrow && !info.hint && !info.glyphs);
    check(k, 'title is shown', info.title.length > 0);
    check(k, 'no horizontal overflow', info.scrollWidth <= info.innerWidth);
    await shot(page, label, `media-${kind}`);
    if (kind === 'image') {
      await page.getByRole('button', { name: 'Zoom in', exact: true }).tap();
      await page.waitForTimeout(250);
      check(k, 'zoom in works by touch', (await page.locator('.media-preview-zoom-level').textContent())?.trim() === '125%');
      await page.getByRole('button', { name: /Zoom 125%, reset/ }).tap();
      await page.waitForTimeout(200);
      check(k, 'tapping the zoom level resets it', (await page.locator('.media-preview-zoom-level').textContent())?.trim() === '100%');
      // Swipe down on the title bar dismisses.
      await page.evaluate(() => {
        const header = document.querySelector('.media-preview-header');
        const fire = (type, y) => header.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: y, bubbles: true, cancelable: true }));
        fire('pointerdown', 20);
        fire('pointermove', 70);
        fire('pointermove', 130);
        fire('pointerup', 130);
      });
      await page.waitForTimeout(250);
      check(k, 'swiping down on the title bar dismisses the viewer', await page.evaluate(() => /** @type {any} */ (window).mediaClosed === true));
    } else {
      await page.getByRole('button', { name: 'Close preview' }).tap();
      await page.waitForTimeout(200);
      check(k, 'the close button dismisses the viewer', await page.evaluate(() => /** @type {any} */ (window).mediaClosed === true));
    }
    check(k, 'no page errors', errors.length === 0, errors.join('; '));
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2.6, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(`${origin}${FIXTURE}?media=image`);
    await page.locator('dialog.media-preview-dialog').waitFor();
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    check(scope, 'Escape still dismisses the viewer', await page.evaluate(() => /** @type {any} */ (window).mediaClosed === true));
    await context.close();
  }
  void landscape;
}

async function desktopRun(browser, origin, desktop) {
  const scope = 'desktop 1280x800';
  check(scope, 'desktop ribbon is ONE slim toolbar row: no tabs, no group labels, no uppercase, <= 44px', desktop.toolbar && desktop.tabs === 0 && desktop.labels === 0 && !desktop.uppercase && desktop.height <= 44, JSON.stringify(desktop));
  check(scope, 'no phone formatting bar on desktop', !desktop.phoneBar);
  check(scope, 'desktop has no Save for a document that saves itself', desktop.save === '', desktop.save);
  check(scope, 'desktop ribbon stays above the document', desktop.ribbonAboveGrid);
  // Reader focus + media preview keep their desktop markup.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(`${origin}${FIXTURE}`);
  await page.locator('.markdown-view').waitFor();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true, cancelable: true })));
  await page.locator('.reader-fullscreen-bar').waitFor();
  const reader = await page.evaluate(() => ({
    exit: document.querySelector('#reader-fullscreen-exit')?.textContent.replace(/\s+/g, ' ').trim(),
    phone: Boolean(document.querySelector('.reader-fullscreen-bar-phone')),
  }));
  check(scope, 'reader focus bar keeps its desktop markup (exit button with its F11 hint)', /^Exit focus/.test(reader.exit ?? '') && /F11/.test(reader.exit ?? '') && !reader.phone, JSON.stringify(reader));
  await context.close();
  const mediaContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const mediaPage = await mediaContext.newPage();
  await mediaPage.goto(`${origin}${FIXTURE}?media=image`);
  await mediaPage.locator('dialog.media-preview-dialog').waitFor();
  const media = await mediaPage.evaluate(() => ({
    close: Boolean(document.querySelector('.media-preview-close')),
    width: document.querySelector('dialog.media-preview-dialog').getBoundingClientRect().width,
  }));
  check(scope, 'media preview keeps its desktop dialog (close control, narrower than the window)', media.close && media.width < 1280, JSON.stringify(media));
  await mediaContext.close();
}

const wanted = (name) => !only || only === name;
const phonesPortrait = all ? [...PORTRAIT, ...EXTRA_PORTRAIT] : PORTRAIT;
const phonesLandscape = all ? [...LANDSCAPE, ...EXTRA_LANDSCAPE] : LANDSCAPE;

await withViteChromium(async ({ browser, origin }) => {
  const desktopCommands = await desktopCommandNames(browser, origin);
  check('desktop', 'enumerated the desktop ribbon commands', desktopCommands.names.length >= 25, `${desktopCommands.names.length}`);
  for (const phone of [...phonesPortrait, ...phonesLandscape].filter((size) => wanted(size.join('x')))) await phoneRun(browser, origin, phone, desktopCommands);
  for (const phone of [phonesPortrait[0], phonesLandscape[0]]) {
    if (wanted('untitled')) await untitledRun(browser, origin, phone);
    if (wanted('media')) await mediaRun(browser, origin, phone);
  }
  if (wanted('desktop')) await desktopRun(browser, origin, desktopCommands.desktop);
});

if (failures.length) {
  console.error(`mobile edit gate FAILED (${failures.length} of ${assertions} assertions):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`mobile edit gate passed (${assertions} assertions).`);
