// ./scripts/lib/mobile-shell-gate.mjs
/**
 * Shell assertions shared by the portrait and landscape phone gates
 * (scripts/mobile_portrait_browser.mjs, scripts/mobile_landscape_browser.mjs).
 *
 * They cover the app frame only: app bar, document switcher sheet, Menu sheet,
 * bottom bar, Files/Inspect drawers and the system-Back hook. Document content,
 * the editing bar, the home screen and media belong to other areas and are
 * checked by the gates themselves for overflow/touch targets only.
 */
import { readFileSync } from 'node:fs';

export function makeChecks() {
  const failures = [];
  let passed = 0;
  return {
    failures,
    get passed() { return passed; },
    check(name, condition, detail = '') {
      if (condition) { passed += 1; return; }
      failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    },
  };
}

export const near = (value, expected, tolerance = 1) => Math.abs(value - expected) <= tolerance;
export const settle = (page, ms = 320) => page.waitForTimeout(ms);

export const rectOf = (page, selector) => page.evaluate((query) => {
  const element = document.querySelector(query);
  if (!element) return null;
  const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
  return { top, bottom, left, right, width, height };
}, selector);

export const pageMetrics = (page) => page.evaluate(() => ({
  layout: document.documentElement.dataset.layout,
  scrollWidth: document.documentElement.scrollWidth,
  bodyScrollWidth: document.body.scrollWidth,
  // Visible shell parts only: collapsed drawers wait off-canvas (visibility: hidden).
  shellScrollWidth: Math.max(0, ...[...document.querySelectorAll('.app-shell > *, .workspace-grid > *')].filter((element) => getComputedStyle(element).visibility === 'visible' && element.getClientRects().length > 0).map((element) => element.getBoundingClientRect().right)),
  innerWidth,
  innerHeight,
}));

/** Visible interactive controls under `roots` smaller than `min` CSS px in either direction. */
export function undersizedControls(page, roots, min = 44) {
  return page.evaluate(({ roots: selectors, size }) => {
    const shown = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.visibility === 'visible' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const label = (element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''} "${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 24)}"`;
    const offenders = [];
    let count = 0;
    for (const selector of selectors) {
      for (const host of document.querySelectorAll(selector)) {
        if (!shown(host)) continue;
        const matches = host.matches('button, [role=tab], input:not([type=checkbox]), select, a[href]') ? [host] : [];
        for (const element of [...matches, ...host.querySelectorAll('button, [role=tab], input:not([type=checkbox]), select, a[href]')]) {
          if (!shown(element) || element.classList.contains('drawer-scrim')) continue;
          count += 1;
          const rect = element.getBoundingClientRect();
          if (rect.width < size - 0.5 || rect.height < size - 0.5) offenders.push(`${label(element)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
        }
      }
    }
    return { count, offenders };
  }, { roots, size: min });
}

/** Static guard for mobile-shell.css: phone-scoped layered rules, nav-sheet-only unlayered rules. */
export function auditShellStylesheet(check) {
  const css = readFileSync(new URL('../../src/styles/mobile-shell.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const layerEnd = css.indexOf('\n}');
  const layered = css.slice(0, layerEnd);
  const unlayered = css.slice(layerEnd + 2);
  const preludes = (text) => [...text.matchAll(/([^{}]+)\{/g)].map((match) => match[1].trim()).filter((prelude) => prelude && !prelude.startsWith('@'));
  const split = (prelude) => prelude.split(/,(?![^(]*\))/).map((part) => part.trim());
  const unscoped = preludes(layered).flatMap(split).filter((part) => !/^:root(\[data-layout='(compact|short)'\]|:is\(\[data-layout='compact'\], \[data-layout='short'\]\))/.test(part));
  check("mobile-shell.css: every layered selector is scoped to the compact/short layouts", unscoped.length === 0, unscoped.slice(0, 3).join(' | '));
  const loose = preludes(unlayered).flatMap(split).filter((part) => !/^dialog\.app-dialog(\.bottom-sheet|\.app-menu-drawer|:is\(\.bottom-sheet, \.app-menu-drawer\)) \.(nav-sheet-|document-switcher-)/.test(part));
  check('mobile-shell.css: unlayered rules only style nav-sheet rows inside a bottom sheet or the menu drawer', loose.length === 0, loose.slice(0, 3).join(' | '));
  check('mobile-shell.css: no !important', !/!important/.test(css));
  check('mobile-shell.css: no uppercase transforms or letter-spacing on UI text', !/text-transform:\s*uppercase/.test(css) && !/letter-spacing:\s*[.\d-]*[1-9]/.test(css));
}

const SHEET_ROWS = ['New document', 'Open a Google link', 'New from a template', 'Open file', 'Recent', 'Full screen', 'Find in document', 'Outline', 'Links and issues', 'Earlier versions', 'Export for offline use', 'Open documents', 'My documents', 'Settings'];
/** Rows behind "More" at the end of the Document group. */
const MORE_ROWS = ['Copy as Markdown', 'Export a copy', 'Check for GitHub', 'Refresh page', 'Back', 'Forward'];

/**
 * A spot on the page that is plain text (not an image or control: a tap on those keeps its own meaning, and
 * touch target adjustment would also pull a tap near an image onto the image).
 */
async function plainPagePoint(page, width, height) {
  return page.evaluate(({ width, height }) => {
    const blocked = 'img, a, button, svg, video, audio, canvas, dialog, summary, label, input, textarea, select, .cm-editor, .mermaid, .graphviz';
    const images = [...document.querySelectorAll('.markdown-view img, .markdown-view svg, .markdown-view a')].map((element) => element.getBoundingClientRect());
    const candidates = [...document.querySelectorAll('.markdown-view p, .markdown-view li, .markdown-view h2, .markdown-view h3')];
    let best = null;
    for (const element of candidates) {
      const rect = element.getBoundingClientRect();
      if (rect.height < 8 || rect.top < 12 || rect.bottom > height - 12 || rect.width < 80) continue;
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + Math.min(rect.height / 2, 20));
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit.closest(blocked)) continue;
      if (images.some((box) => y > box.top - 24 && y < box.bottom + 24 && x > box.left - 24 && x < box.right + 24)) continue;
      const distance = Math.abs(y - height * 0.62);
      if (!best || distance < best.distance) best = { x, y, distance };
    }
    return best ? [best.x, best.y] : [Math.round(width / 2), Math.round(height * 0.62)];
  }, { width, height });
}

/** The hamburger opens the app menu drawer (the phone's only menu). */
export async function openMenu(page, wait = 450) {
  await page.getByRole('button', { name: 'Open menu', exact: true }).tap(); await settle(page, wait);
}

/** Read, Raw or Split through the app menu, the one place a phone changes the view. */
export async function pickView(page, name, wait = 700) {
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('radio', { name, exact: true }).tap(); await settle(page, wait);
}

/** Files now lives one tap inside the app menu. */
export async function openFilesDrawer(page, wait = 450) {
  await openMenu(page, 350);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'My documents' }).tap(); await settle(page, wait);
}

/**
 * Document state (several documents open). `page` must already show a document in
 * reading mode with `expectedTitle` as the active document title and `count` documents open.
 */
export async function runDocumentShell({ page, tag, orientation, width, height, count, check, shot }) {
  const portrait = orientation === 'portrait';
  const drawerExpected = portrait ? Math.min(0.86 * width, 360) : Math.min(0.46 * width, 380);

  // Startup documents open one after another; opening a document closes any drawer, so wait for all of them.
  await page.waitForFunction((expected) => document.querySelector('.app-bar-badge')?.textContent?.trim() === String(expected), count, { timeout: 15000 });
  await settle(page, 600);
  // ---- structure ------------------------------------------------------------
  const metrics = await pageMetrics(page);
  check(`${tag}: data-layout is ${portrait ? 'compact' : 'short'}`, metrics.layout === (portrait ? 'compact' : 'short'), metrics.layout);
  check(`${tag}: no horizontal overflow`, metrics.scrollWidth <= metrics.innerWidth && metrics.bodyScrollWidth <= metrics.innerWidth && metrics.shellScrollWidth <= metrics.innerWidth, JSON.stringify(metrics));
  check(`${tag}: no document tab strip on a phone`, (await page.locator('.document-tabs-bar, .document-tab, .tab-strip').count()) === 0);
  check(`${tag}: no floating Files/Inspect restore chips`, (await page.locator('.sidebar-restore').count()) === 0);
  const toolbar = await rectOf(page, '.app-toolbar');
  // Upright the controls are a bar along the top; on its side a rail along the left edge, so the page keeps its height.
  if (portrait) check(`${tag}: app bar is 56px`, near(toolbar.height, 56), `${toolbar.height}`);
  else check(`${tag}: the controls are a 56px rail the full height of the screen`, near(toolbar.width - (await insetLeft(page)), 56) && near(toolbar.top, 0) && near(toolbar.bottom, height, 1), JSON.stringify(toolbar));
  const bottom = await rectOf(page, '.bottom-bar');
  check(`${tag}: no bottom bar: the status anchor has no height`, near(bottom.height, 0, 0.5), `${bottom.height}`);
  const grid = await rectOf(page, '.workspace-grid');
  check(`${tag}: document area starts right next to the controls`, portrait ? near(grid.top, toolbar.bottom) : near(grid.left, toolbar.right) && near(grid.top, 0), `${JSON.stringify(grid)} vs ${JSON.stringify(toolbar)}`);
  check(`${tag}: document area runs to the viewport bottom (the freed bottom-bar row)`, near(grid.bottom, height, 1), `${grid.bottom} vs ${height}`);
  const toolbarTargets = await undersizedControls(page, ['.app-toolbar'], 44);
  check(`${tag}: app bar controls are >= 44px`, toolbarTargets.count >= 4 && toolbarTargets.offenders.length === 0, JSON.stringify(toolbarTargets));
  const barRects = await page.evaluate(() => [...document.querySelectorAll('.app-toolbar button')].map((button) => button.getBoundingClientRect().toJSON()));
  check(`${tag}: app bar controls do not overlap each other`, barRects.every((rect, index) => barRects.every((other, otherIndex) => index === otherIndex || rect.right <= other.left + 0.5 || other.right <= rect.left + 0.5 || rect.bottom <= other.top || other.bottom <= rect.top)), JSON.stringify(barRects));
  check(`${tag}: app bar controls stay inside the viewport`, barRects.every((rect) => rect.left >= -0.5 && rect.right <= width + 0.5), JSON.stringify(barRects));

  // ---- app bar content --------------------------------------------------------
  check(`${tag}: app bar has the hamburger, Search and Write/Done`, await Promise.all([
    page.getByRole('button', { name: 'Open menu', exact: true }).count(),
    page.getByRole('button', { name: 'Search…', exact: true }).count(),
    page.locator('.toolbar-edit').count(),
  ]).then((counts) => counts.every((value) => value === 1)));
  check(`${tag}: no 3-dot menu button and no separate Files button in the app bar`, (await page.locator('.toolbar-more, .toolbar-files').count()) === 0 && (await page.locator('.app-toolbar').getByRole('button', { name: /^(Menu|Open files)$/ }).count()) === 0);
  const orderNames = await page.evaluate(() => [...document.querySelectorAll('.app-toolbar > *')].map((node) => node.className.split(' ').find((name) => /^(toolbar-menu|app-bar-title|toolbar-save|command-trigger|toolbar-edit)$/.test(name)) ?? node.className));
  check(`${tag}: app bar order is menu, title, search, write, with no Save for a document that saves itself`, orderNames.join('>') === 'toolbar-menu>app-bar-title>command-trigger>toolbar-edit', orderNames.join('>'));
  check(`${tag}: desktop Back/Forward/Settings buttons are not in the app bar`, (await page.locator('.app-toolbar').getByRole('button', { name: /^(Go back|Go forward|Open settings)$/ }).count()) === 0);
  const editLabel = await page.locator('.toolbar-edit').getAttribute('aria-label');
  check(`${tag}: the pencil says what it does`, editLabel === 'Write on the page', editLabel ?? '');
  const title = await page.evaluate(() => {
    const name = document.querySelector('.app-bar-name');
    const style = getComputedStyle(name);
    return { text: name.textContent.trim(), weight: Number(style.fontWeight), size: parseFloat(style.fontSize), ellipsis: style.textOverflow, upper: style.textTransform, spacing: style.letterSpacing, badge: document.querySelector('.app-bar-badge')?.textContent?.trim() ?? '', subtitle: document.querySelector('.app-bar-subtitle') ? getComputedStyle(document.querySelector('.app-bar-subtitle')).display : 'none' };
  });
  check(`${tag}: title is 17px semibold, one line with an ellipsis, sentence case`, title.size === 17 && title.weight >= 600 && title.ellipsis === 'ellipsis' && title.upper === 'none' && title.spacing === 'normal', JSON.stringify(title));
  check(`${tag}: title shows how many documents are open`, title.badge === String(count), JSON.stringify(title));
  if (portrait) check(`${tag}: portrait title has a muted subtitle line`, title.subtitle !== 'none', JSON.stringify(title));

  // ---- view switching (no bottom bar) ---------------------------------------------------
  check(`${tag}: the desktop view tabs are not on a phone`, (await page.locator('.view-switcher').count()) === 0);
  const bar = await page.evaluate(() => ({
    details: [...document.querySelectorAll('.status-meta, .status-live')].some((element) => element.getClientRects().length > 0),
    live: document.querySelector('.status-message')?.getAttribute('aria-live') ?? '',
  }));
  check(`${tag}: the word count and the status dot are not shown on a phone`, !bar.details, JSON.stringify(bar));
  check(`${tag}: status message stays an aria-live region`, bar.live === 'polite');

  // ---- Files drawer ---------------------------------------------------------------
  await openFilesDrawer(page);
  const left = await rectOf(page, '.left-sidebar');
  check(`${tag}: Files drawer is ~${Math.round(drawerExpected)}px wide and starts at the edge`, near(left.width, drawerExpected, 2) && near(left.left, 0, 1), JSON.stringify(left));
  check(`${tag}: Files drawer is full height (covers the app bar)`, near(left.top, 0, 1) && near(left.bottom, height, 1), JSON.stringify(left));
  const scrim = await rectOf(page, '.drawer-scrim');
  check(`${tag}: scrim covers the whole screen including the app bar`, scrim && near(scrim.top, 0, 1) && near(scrim.height, height, 1) && near(scrim.width, width, 1), JSON.stringify(scrim));
  check(`${tag}: Inspect drawer stays closed while Files is open`, (await page.evaluate(() => getComputedStyle(document.querySelector('.right-sidebar')).visibility)) === 'hidden');
  const drawerTargets = await undersizedControls(page, ['.left-sidebar'], 44);
  check(`${tag}: Files drawer controls are >= 44px`, drawerTargets.count > 0 && drawerTargets.offenders.length === 0, JSON.stringify(drawerTargets));
  const drawerText = await page.locator('.left-sidebar').innerText();
  check(`${tag}: Files drawer shows no raw file system paths`, !/\/simulated\//.test(drawerText), drawerText.slice(0, 120));
  const drawerStyle = await page.evaluate(() => {
    const heading = document.querySelector('.left-sidebar .sidebar-heading, .left-sidebar .recent-sidebar-title');
    const row = document.querySelector('.left-sidebar .tree-row, .left-sidebar .recent-sidebar-item');
    const headingStyle = heading ? getComputedStyle(heading) : null;
    return { upper: headingStyle?.textTransform, spacing: headingStyle?.letterSpacing, rowHeight: row?.getBoundingClientRect().height ?? 0 };
  });
  check(`${tag}: drawer section headers are sentence case without letter-spacing`, drawerStyle.upper === 'none' && drawerStyle.spacing === 'normal', JSON.stringify(drawerStyle));
  check(`${tag}: drawer rows are >= 52px`, drawerStyle.rowHeight >= 51.5, JSON.stringify(drawerStyle));
  await shot(page, `${tag}-drawer-files`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  check(`${tag}: Escape closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  await openFilesDrawer(page, 400);
  const closeIcon = await page.getByRole('button', { name: 'Collapse left sidebar' }).tap({ timeout: 5000 }).then(() => null, (error) => String(error.message).split('\n')[0]);
  check(`${tag}: the Files drawer close icon can be tapped`, closeIcon === null, `${closeIcon} drawer=${await page.evaluate(() => `${getComputedStyle(document.querySelector('.left-sidebar')).visibility}/${document.documentElement.dataset.layout}`)}`);
  if (closeIcon) await page.keyboard.press('Escape');
  await settle(page, 350);
  check(`${tag}: the close icon closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  await openFilesDrawer(page, 400);
  await page.touchscreen.tap(width - 6, Math.round(height / 2)); await settle(page, 350);
  check(`${tag}: tapping the scrim closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  check(`${tag}: collapsed drawers are hidden from assistive technology (visibility: hidden)`, await page.evaluate(() => ['.left-sidebar', '.right-sidebar'].every((selector) => getComputedStyle(document.querySelector(selector)).visibility === 'hidden')));

  // ---- system Back ------------------------------------------------------------------
  const guarded = () => page.evaluate(() => Boolean(history.state?.markdownDesktopOverlay));
  check(`${tag}: no history entry is held while nothing is open`, !(await guarded()));
  await openFilesDrawer(page, 400);
  check(`${tag}: an open drawer holds one history entry`, await guarded());
  await page.goBack(); await settle(page, 400);
  check(`${tag}: system Back closes the Files drawer and stays in the app`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden' && await page.locator('.app-shell').count() === 1);
  await openMenu(page);
  const menuGuard = await guarded();
  await page.goBack(); await settle(page, 400);
  check(`${tag}: system Back closes the app menu first`, menuGuard && (await page.locator('dialog[open].app-menu-drawer').count()) === 0 && await page.locator('.app-shell').count() === 1, `guard=${menuGuard}`);
  await openFilesDrawer(page, 400);
  await page.keyboard.press('Escape'); await settle(page, 400);
  check(`${tag}: closing with Escape releases the unused history entry`, !(await guarded()));

  // ---- App menu drawer ---------------------------------------------------------------
  await openMenu(page);
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  check(`${tag}: the hamburger opens the app menu drawer`, await sheet.isVisible());
  for (const name of SHEET_ROWS) {
    check(`${tag}: Menu offers "${name}"`, (await sheet.getByRole('button', { name: new RegExp(`^${name}`) }).count()) >= 1);
  }
  const more = sheet.locator('[data-menu-id="more"]');
  const moreRows = () => sheet.getByRole('button', { name: new RegExp(`^(${MORE_ROWS.join('|')})`) }).count();
  check(`${tag}: the less common rows wait behind "More"`, (await moreRows()) === 0 && (await more.innerText()).trim() === 'More' && (await more.getAttribute('aria-expanded')) === 'false');
  await more.tap(); await settle(page, 150);
  check(`${tag}: "More" stays in the menu, turns into "Less" and says it is open`, (await more.innerText()).trim() === 'Less' && (await more.getAttribute('aria-expanded')) === 'true');
  for (const name of MORE_ROWS) {
    check(`${tag}: Menu → More offers "${name}"`, (await sheet.getByRole('button', { name: new RegExp(`^${name}`) }).count()) === 1);
  }
  const sheetBox = await rectOf(page, 'dialog.app-menu-drawer');
  check(`${tag}: the drawer hugs the leading edge, is full height and ~${Math.round(drawerExpected)}px wide`, near(sheetBox.left, 0, 1) && near(sheetBox.top, 0, 1) && near(sheetBox.bottom, height, 1) && near(sheetBox.width, drawerExpected, 2), JSON.stringify(sheetBox));
  check(`${tag}: the drawer body scrolls`, await page.evaluate(() => ['auto', 'scroll'].includes(getComputedStyle(document.querySelector('dialog.app-menu-drawer .app-menu-body')).overflowY)));
  const rows = await page.evaluate(() => [...document.querySelectorAll('dialog.app-menu-drawer .nav-sheet-row')].map((row) => { const rect = row.getBoundingClientRect(); return { h: rect.height, w: rect.width }; }));
  check(`${tag}: drawer rows are full width and >= 48px high`, rows.length >= SHEET_ROWS.length + MORE_ROWS.length && rows.every((row) => row.h >= 47.5 && row.w >= sheetBox.width - 40), JSON.stringify(rows.slice(0, 3)));
  const headingStyle = await page.evaluate(() => { const style = getComputedStyle(document.querySelector('dialog.app-menu-drawer .nav-sheet-heading')); return { upper: style.textTransform, spacing: style.letterSpacing, size: parseFloat(style.fontSize) }; });
  check(`${tag}: drawer section headers are 12px sentence case`, headingStyle.upper === 'none' && headingStyle.spacing === 'normal' && headingStyle.size === 12, JSON.stringify(headingStyle));
  const headings = await sheet.locator('.nav-sheet-heading').allTextContents();
  check(`${tag}: drawer groups are Reading / Document / App / Document info`, headings.join('|') === 'Reading|Document|App|Document info', headings.join('|'));
  const views = await sheet.getByRole('radio').evaluateAll((nodes) => nodes.map((node) => `${node.textContent.trim()}:${node.getAttribute('aria-checked')}`));
  check(`${tag}: the View control is ${portrait ? 'Read | Write | Raw' : 'Read | Write | Raw | Split'} with one choice checked`, views.map((entry) => entry.split(':')[0]).join('|') === (portrait ? 'Read|Write|Raw' : 'Read|Write|Raw|Split') && views.filter((entry) => entry.endsWith(':true')).length === 1, views.join('|'));
  const viewTargets = await undersizedControls(page, ['dialog.app-menu-drawer .app-menu-views'], 44);
  check(`${tag}: View segments are >= 44px`, viewTargets.count === views.length && viewTargets.offenders.length === 0, JSON.stringify(viewTargets));
  check(`${tag}: Menu Forward is disabled before any navigation`, await sheet.getByRole('button', { name: 'Forward' }).isDisabled());
  const info = await sheet.locator('.nav-sheet-info').innerText();
  check(`${tag}: Menu reports word count, character count and version`, /Words\s*[\d,]+/.test(info) && /Characters\s*[\d,]+/.test(info) && /Version\s*v?\d/.test(info), info.replace(/\s+/g, ' '));
  const drawerTargets2 = await undersizedControls(page, ['dialog.app-menu-drawer'], 44);
  check(`${tag}: every drawer control is >= 44px`, drawerTargets2.offenders.length === 0, JSON.stringify(drawerTargets2));
  await shot(page, `${tag}-menu`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  check(`${tag}: Escape closes the app menu`, (await page.locator('dialog[open].app-menu-drawer').count()) === 0);
  await openMenu(page, 400);
  await page.touchscreen.tap(width - 6, Math.round(height / 2)); await settle(page, 400);
  check(`${tag}: tapping the scrim closes the app menu`, (await page.locator('dialog[open].app-menu-drawer').count()) === 0);
  check(`${tag}: closing the menu returns focus to the hamburger`, await page.evaluate(() => document.activeElement?.classList.contains('toolbar-menu')), await page.evaluate(() => document.activeElement?.className));

  // The View control: Raw takes over the whole page and the pencil stays, Read brings the page back.
  const viewAt = () => page.evaluate(() => {
    const shown = (selector) => { const element = document.querySelector(selector); return Boolean(element) && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'; };
    return { read: shown('.rendered-pane'), raw: shown('.source-pane:not(.source-hidden)'), write: shown('.writing-pane'), menus: document.querySelectorAll('dialog[open].app-menu-drawer').length };
  });
  await pickView(page, 'Raw');
  const raw = await viewAt();
  check(`${tag}: Menu → View → Raw closes the drawer and shows only the Markdown`, raw.menus === 0 && raw.raw && !raw.read && !raw.write, JSON.stringify(raw));
  await pickView(page, 'Read');
  const read = await viewAt();
  check(`${tag}: Menu → View → Read brings back only the page`, read.menus === 0 && read.read && !read.raw && !read.write, JSON.stringify(read));
  // The pencil: one tap to write on the page, one tap on the tick to read again.
  await page.locator('.toolbar-edit').tap();
  await page.locator('.cm-live .cm-content').waitFor(); await settle(page, 400);
  const writing = await viewAt();
  const doneLabel = await page.locator('.toolbar-edit').getAttribute('aria-label');
  check(`${tag}: the pencil opens the page for writing and becomes "Done writing"`, writing.write && !writing.read && !writing.raw && doneLabel === 'Done writing', `${JSON.stringify(writing)} ${doneLabel}`);
  await page.locator('.toolbar-edit').tap(); await settle(page, 500);
  const done = await viewAt();
  check(`${tag}: the tick returns to reading`, done.read && !done.write && (await page.locator('.toolbar-edit').getAttribute('aria-label')) === 'Write on the page', JSON.stringify(done));

  // Inspect
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Links and issues' }).tap(); await settle(page, 450);
  check(`${tag}: Menu → Links and issues closes the menu and opens the Inspect drawer`, (await page.locator('dialog[open].app-menu-drawer').count()) === 0 && (await page.evaluate(() => getComputedStyle(document.querySelector('.right-sidebar')).visibility)) === 'visible');
  const right = await rectOf(page, '.right-sidebar');
  check(`${tag}: Inspect drawer hugs the trailing edge and is full height`, near(right.right, width, 1) && near(right.top, 0, 1) && near(right.bottom, height, 1) && near(right.width, drawerExpected, 2), JSON.stringify(right));
  const inspectTargets = await undersizedControls(page, ['.right-sidebar'], 44);
  check(`${tag}: Inspect drawer controls are >= 44px`, inspectTargets.count >= 6 && inspectTargets.offenders.length === 0, JSON.stringify(inspectTargets));
  const inspectInfo = await page.evaluate(() => ({ tabsScroll: getComputedStyle(document.querySelector('.right-panel-tabs')).overflowX, list: getComputedStyle(document.querySelector('.right-sidebar .panel-list')).overflowY, title: document.querySelector('.right-sidebar .drawer-title') ? getComputedStyle(document.querySelector('.right-sidebar .drawer-title')).display : 'none' }));
  check(`${tag}: Inspect tabs are one scrolling row and the list scrolls`, inspectInfo.tabsScroll === 'auto' && inspectInfo.list === 'auto', JSON.stringify(inspectInfo));
  if (portrait) check(`${tag}: Inspect drawer has a title row`, inspectInfo.title !== 'none', JSON.stringify(inspectInfo));
  for (const name of ['Links', 'Backlinks', 'Issues', 'Properties']) {
    await page.getByRole('tab', { name, exact: true }).tap(); await settle(page, 120);
    const targets = await undersizedControls(page, ['.right-sidebar'], 44);
    check(`${tag}: Inspect ${name} panel: controls >= 44px, no overflow`, targets.offenders.length === 0 && (await pageMetrics(page)).scrollWidth <= width, JSON.stringify(targets));
  }
  await page.getByRole('tab', { name: 'Outline', exact: true }).tap(); await settle(page, 120);
  await shot(page, `${tag}-drawer-inspect`);
  // Only one drawer at a time: a command found through Search opens the other drawer.
  await page.keyboard.press('Control+k'); await page.locator('dialog.quick-open[open]').waitFor(); await page.keyboard.type('Show Files'); await page.keyboard.press('Enter'); await settle(page, 450);
  const exclusive = await page.evaluate(() => ({ left: getComputedStyle(document.querySelector('.left-sidebar')).visibility, right: getComputedStyle(document.querySelector('.right-sidebar')).visibility }));
  check(`${tag}: only one drawer is open at a time`, exclusive.left === 'visible' && exclusive.right === 'hidden', JSON.stringify(exclusive));
  await page.keyboard.press('Escape'); await settle(page, 400);
  // Search rides the same history guard: system Back closes it before anything else.
  await page.keyboard.press('Control+k'); await page.locator('dialog.quick-open[open]').waitFor(); await settle(page, 200);
  const searchGuard = await page.evaluate(() => Boolean(history.state?.markdownDesktopOverlay));
  await page.goBack(); await settle(page, 350);
  check(`${tag}: system Back closes Search`, searchGuard && (await page.locator('dialog.quick-open[open]').count()) === 0, `guard=${searchGuard}`);
  check(`${tag}: Escape closes whichever drawer is open`, await page.evaluate(() => ['.left-sidebar', '.right-sidebar'].every((selector) => getComputedStyle(document.querySelector(selector)).visibility === 'hidden')));

  // Settings and Files from the menu
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Settings/ }).tap(); await settle(page, 450);
  const settings = await rectOf(page, 'dialog.settings-modal');
  check(`${tag}: Menu → Settings opens the Settings dialog inside the viewport`, settings && settings.left >= 0 && settings.right <= width + 0.5 && settings.top >= 0 && settings.bottom <= height + 0.5, JSON.stringify(settings));
  await page.keyboard.press('Escape'); await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'My documents' }).tap(); await settle(page, 450);
  check(`${tag}: Menu → Files opens the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'visible');
  await page.keyboard.press('Escape'); await settle(page, 350);

  // Copy as Markdown reports through the status line
  await openMenu(page, 400);
  await page.locator('dialog.app-menu-drawer [data-menu-id="more"]').tap();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Copy as Markdown' }).tap(); await settle(page, 400);
  const message = await page.evaluate(() => { const element = document.querySelector('.status-message'); const rect = element.getBoundingClientRect(); return { text: element.textContent.trim(), width: rect.width, quiet: document.querySelector('.bottom-bar').classList.contains('quiet') }; });
  check(`${tag}: a real status message is shown in the bottom bar`, message.text.length > 0 && message.width > 40 && !message.quiet, JSON.stringify(message));
  // The message floats above the chrome like a snackbar (inside the viewport, clear of the bottom bar) and goes quiet again.
  const snack = await page.evaluate(() => { const rect = document.querySelector('.status-message').getBoundingClientRect(); const bar = document.querySelector('.bottom-bar').getBoundingClientRect(); const style = getComputedStyle(document.querySelector('.status-message')); return { fresh: document.querySelector('.status-bar').hasAttribute('data-fresh'), left: rect.left, right: rect.right, bottom: rect.bottom, barTop: bar.top, position: style.position, upper: style.textTransform }; });
  check(`${tag}: the status message is a snackbar above the bottom bar, inside the viewport`, snack.fresh && snack.position === 'absolute' && snack.left >= 0 && snack.right <= width + 0.5 && snack.bottom <= snack.barTop + 0.5 && snack.upper === 'none', JSON.stringify(snack));
  await shot(page, `${tag}-status`);
  await page.waitForFunction(() => !document.querySelector('.status-bar').hasAttribute('data-fresh'), undefined, { timeout: 9000 });
  check(`${tag}: the status message is gone again after a few seconds`, (await page.evaluate(() => document.querySelector('.status-message').getBoundingClientRect().width)) <= 2);

  // ---- Document switcher -------------------------------------------------------------------
  const activeTitle = (await page.locator('.app-bar-name').textContent()).trim();
  await page.locator('button.app-bar-title').tap(); await settle(page, 450);
  const switcher = page.getByRole('dialog', { name: 'Open documents' });
  check(`${tag}: title tap opens the Open documents sheet`, await switcher.isVisible());
  check(`${tag}: the switcher lists every open document`, (await switcher.locator('.document-switcher-list .nav-sheet-item').count()) === count);
  check(`${tag}: the current document is marked`, (await switcher.locator('[aria-current="true"]').count()) === 1 && (await switcher.locator('[aria-current="true"]').getAttribute('aria-label')).includes(activeTitle));
  const switcherTargets = await undersizedControls(page, ['dialog.bottom-sheet'], 44);
  check(`${tag}: switcher controls are >= 44px`, switcherTargets.offenders.length === 0, JSON.stringify(switcherTargets));
  check(`${tag}: the switcher offers "Open another file" and "New document"`, (await switcher.getByRole('button', { name: 'Open another file' }).count()) === 1 && (await switcher.getByRole('button', { name: 'New document' }).count()) === 1);
  await shot(page, `${tag}-switcher`);
  const other = (await switcher.locator('.document-switcher-list .nav-sheet-row:not([aria-current])').first().textContent()).trim();
  await switcher.locator('.document-switcher-list .nav-sheet-row:not([aria-current])').first().tap(); await settle(page, 500);
  check(`${tag}: choosing a document switches to it and closes the sheet`, (await page.locator('dialog[open].bottom-sheet').count()) === 0 && (await page.locator('.app-bar-name').textContent()).trim() === other, `${other} vs ${await page.locator('.app-bar-name').textContent()}`);
  await page.locator('button.app-bar-title').tap(); await settle(page, 400);
  const closeLabel = await page.locator('dialog.bottom-sheet .nav-sheet-action').last().getAttribute('aria-label');
  await page.locator('dialog.bottom-sheet .nav-sheet-action').last().tap(); await settle(page, 450);
  check(`${tag}: closing a document from the switcher removes it (${closeLabel})`, (await page.locator('dialog.bottom-sheet .document-switcher-list .nav-sheet-item').count()) === count - 1 && (await page.locator('.app-bar-badge').textContent()).trim() === String(count - 1));
  await page.keyboard.press('Escape'); await settle(page, 350);
  check(`${tag}: Escape closes the switcher`, (await page.locator('dialog[open].bottom-sheet').count()) === 0);

  // ---- Full-screen reader from the menu -------------------------------------------------------
  const scrollBefore = await page.evaluate(() => document.querySelector('.document-views')?.scrollTop ?? 0);
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Full screen/ }).tap(); await settle(page, 600);
  const reader = await page.evaluate(() => {
    const overlay = document.querySelector('.reader-fullscreen-bar-phone');
    const toolbar = document.querySelector('.app-toolbar');
    const grid = document.querySelector('.workspace-grid').getBoundingClientRect();
    return { overlay: Boolean(overlay), hidden: overlay?.classList.contains('is-hidden'), toolbar: toolbar ? getComputedStyle(toolbar).display : 'none', gridTop: grid.top, gridBottom: grid.bottom, scrollWidth: document.documentElement.scrollWidth, inner: innerWidth, position: overlay ? getComputedStyle(overlay).position : '' };
  });
  check(`${tag}: Menu → Full screen enters full screen without overflow`, reader.overlay && reader.scrollWidth <= reader.inner, JSON.stringify(reader));
  check(`${tag}: full screen hides the app bar and the document fills the screen`, reader.toolbar === 'none' && reader.gridTop <= 24.5 && near(reader.gridBottom, height, 1), JSON.stringify(reader));
  check(`${tag}: the overlay is shown on entry and floats over the page (absolute)`, reader.hidden === false && reader.position === 'absolute', JSON.stringify(reader));
  const readerTargets = await undersizedControls(page, ['.reader-fullscreen-bar-phone'], 44);
  check(`${tag}: full-screen overlay controls are >= 44px`, readerTargets.count >= 4 && readerTargets.offenders.length === 0, JSON.stringify(readerTargets));
  const names = await page.locator('.reader-fullscreen-bar-phone button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  check(`${tag}: overlay offers Exit full screen, Find, Outline and Reading text size`, ['Exit full screen', 'Find in document', 'Outline', 'Reading text size'].every((name) => names.includes(name)), names.join('|'));
  check(`${tag}: the reading progress hairline stays in full screen`, await page.locator('.reader-progress').count() === 1);
  await shot(page, `${tag}-reader`);
  const fullScrollTop = await page.evaluate(() => document.querySelector('.document-views')?.scrollTop ?? 0);
  await page.waitForFunction(() => document.querySelector('.reader-fullscreen-bar-phone')?.classList.contains('is-hidden'), undefined, { timeout: 9000 });
  check(`${tag}: the overlay hides itself after a few seconds without moving the page`, (await page.evaluate(() => document.querySelector('.document-views')?.scrollTop ?? 0)) === fullScrollTop);
  await page.touchscreen.tap(...(await plainPagePoint(page, width, height))); await settle(page, 350);
  check(`${tag}: a tap on the page shows the overlay again`, await page.evaluate(() => !document.querySelector('.reader-fullscreen-bar-phone').classList.contains('is-hidden')));
  await page.touchscreen.tap(...(await plainPagePoint(page, width, height))); await settle(page, 350);
  check(`${tag}: the next tap hides it`, await page.evaluate(() => document.querySelector('.reader-fullscreen-bar-phone').classList.contains('is-hidden')));
  const fullGuard = await guarded();
  await page.goBack(); await settle(page, 450);
  check(`${tag}: system Back exits full screen first and stays in the app`, fullGuard && (await page.locator('.reader-fullscreen-bar').count()) === 0 && await page.locator('.app-toolbar').isVisible());
  check(`${tag}: the reading position is unchanged after a full-screen round trip`, Math.abs((await page.evaluate(() => document.querySelector('.document-views')?.scrollTop ?? 0)) - scrollBefore) <= 2);
  // Exit button path
  await openMenu(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Full screen/ }).tap(); await settle(page, 500);
  await page.locator('#reader-fullscreen-exit').tap(); await settle(page, 400);
  check(`${tag}: Exit full screen restores the app bar`, (await page.locator('.reader-fullscreen-bar').count()) === 0 && await page.locator('.app-toolbar').isVisible());
}

/** The camera cutout strip is part of the rail when there is one. */
const insetLeft = (page) => page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-left')) || 0);

/** Home (no document, recent files present). */
export async function runWelcomeShell({ page, tag, orientation, width, height, check, shot }) {
  const portrait = orientation === 'portrait';
  const metrics = await pageMetrics(page);
  check(`${tag}: data-layout is ${portrait ? 'compact' : 'short'}`, metrics.layout === (portrait ? 'compact' : 'short'), metrics.layout);
  check(`${tag}: no horizontal overflow`, metrics.scrollWidth <= metrics.innerWidth && metrics.bodyScrollWidth <= metrics.innerWidth, JSON.stringify(metrics));
  check(`${tag}: no tab strip and no restore chips`, (await page.locator('.document-tabs-bar, .sidebar-restore').count()) === 0);
  check(`${tag}: app bar shows the app name without a pencil`, (await page.locator('.app-bar-name').textContent()).trim() === 'Deltos Slate' && (await page.locator('.toolbar-edit').count()) === 0);
  const toolbar = await rectOf(page, '.app-toolbar');
  check(`${tag}: the controls are a 56px ${portrait ? 'bar' : 'rail'}`, portrait ? near(toolbar.height, 56) : near(toolbar.width - (await insetLeft(page)), 56), JSON.stringify(toolbar));
  const bottomHeight = await page.evaluate(() => document.querySelector('.bottom-bar').getBoundingClientRect().height);
  check(`${tag}: no bottom bar chrome`, bottomHeight < 0.5, `${bottomHeight}`);
  const targets = await undersizedControls(page, ['.app-toolbar'], 44);
  check(`${tag}: app bar controls are >= 44px`, targets.offenders.length === 0, JSON.stringify(targets));
  await openFilesDrawer(page);
  const rows = await page.evaluate(() => [...document.querySelectorAll('.left-sidebar .recent-sidebar-item')].map((row) => ({ h: row.getBoundingClientRect().height, text: row.textContent.trim() })));
  check(`${tag}: Files drawer lists "Open file" plus the recent files as 52px rows`, rows.length >= 2 && rows[0].text.startsWith('Open file') && rows.every((row) => row.h >= 51.5), JSON.stringify(rows));
  const text = await page.locator('.left-sidebar').innerText();
  check(`${tag}: recent files show a name and a short folder line, never a path`, !/\//.test(text), text.replace(/\s+/g, ' ').slice(0, 160));
  check(`${tag}: no Search tab or folder chrome without a workspace`, (await page.locator('.left-sidebar #left-search-tab, .left-sidebar .recent-sidebar-open').evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).length)) === 0);
  const drawerTargets = await undersizedControls(page, ['.left-sidebar'], 44);
  check(`${tag}: drawer controls are >= 44px`, drawerTargets.offenders.length === 0, JSON.stringify(drawerTargets));
  await shot(page, `${tag}-drawer`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  await openMenu(page);
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  check(`${tag}: Menu without a document offers only app actions`, (await sheet.getByRole('button', { name: /^(Open file|Recent|Settings|My documents)/ }).count()) === 4 && (await sheet.getByRole('button', { name: /^(Copy as Markdown|More)/ }).count()) === 0);
  await shot(page, `${tag}-menu`);
  await page.keyboard.press('Escape'); await settle(page, 300);
}
