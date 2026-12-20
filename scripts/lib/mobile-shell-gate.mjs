// ./scripts/lib/mobile-shell-gate.mjs
/**
 * Shell assertions shared by the portrait and landscape phone gates
 * (scripts/mobile_portrait_browser.mjs, scripts/mobile_landscape_browser.mjs).
 *
 * They cover the app frame only: app bar, document switcher sheet, Menu sheet,
 * bottom bar, Files/Inspect drawers and the system-Back hook. Document content,
 * the editing bar, the welcome screen and media belong to other areas and are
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
  const css = readFileSync(new URL('../../src/styles/mobile-shell.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const layerEnd = css.indexOf('\n}');
  const layered = css.slice(0, layerEnd);
  const unlayered = css.slice(layerEnd + 2);
  const preludes = (text) => [...text.matchAll(/([^{}]+)\{/g)].map((match) => match[1].trim()).filter((prelude) => prelude && !prelude.startsWith('@'));
  const split = (prelude) => prelude.split(/,(?![^(]*\))/).map((part) => part.trim());
  const unscoped = preludes(layered).flatMap(split).filter((part) => !/^:root(\[data-layout='(compact|short)'\]|:is\(\[data-layout='compact'\], \[data-layout='short'\]\))/.test(part));
  check("mobile-shell.css: every layered selector is scoped to the compact/short layouts", unscoped.length === 0, unscoped.slice(0, 3).join(' | '));
  const loose = preludes(unlayered).flatMap(split).filter((part) => !/^dialog\.app-dialog\.bottom-sheet \.(nav-sheet-|document-switcher-)/.test(part));
  check('mobile-shell.css: unlayered rules only style nav-sheet rows inside a bottom sheet', loose.length === 0, loose.slice(0, 3).join(' | '));
  check('mobile-shell.css: no !important', !/!important/.test(css));
  check('mobile-shell.css: no uppercase transforms or letter-spacing on UI text', !/text-transform:\s*uppercase/.test(css) && !/letter-spacing:\s*[.\d-]*[1-9]/.test(css));
}

const SHEET_ROWS = ['Find in document', 'Copy source', 'Export a copy', 'Export HTML', 'Focus reader', 'Compatibility report', 'Refresh preview', 'Back', 'Forward', 'Open documents', 'Files', 'Inspect', 'Open file', 'Recent', 'Settings'];

/**
 * Document state (several documents open). `page` must already show a document in
 * reading mode with `expectedTitle` as the active document title and `count` documents open.
 */
export async function runDocumentShell({ page, tag, orientation, width, height, count, check, shot }) {
  const portrait = orientation === 'portrait';
  const barHeight = portrait ? 56 : 48;
  const bottomHeight = portrait ? 52 : 48;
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
  check(`${tag}: app bar is ${barHeight}px`, near(toolbar.height, barHeight), `${toolbar.height}`);
  const bottom = await rectOf(page, '.bottom-bar');
  check(`${tag}: bottom bar is ${bottomHeight}px`, near(bottom.height, bottomHeight), `${bottom.height}`);
  check(`${tag}: bottom bar sits on the viewport bottom`, near(bottom.bottom, height, 1), `${bottom.bottom} vs ${height}`);
  const grid = await rectOf(page, '.workspace-grid');
  check(`${tag}: document area starts directly below the app bar`, near(grid.top, toolbar.bottom), `${grid.top} vs ${toolbar.bottom}`);
  const toolbarTargets = await undersizedControls(page, ['.app-toolbar'], 44);
  check(`${tag}: app bar controls are >= 44px`, toolbarTargets.count >= 4 && toolbarTargets.offenders.length === 0, JSON.stringify(toolbarTargets));
  const barRects = await page.evaluate(() => [...document.querySelectorAll('.app-toolbar button')].map((button) => button.getBoundingClientRect().toJSON()));
  check(`${tag}: app bar controls do not overlap each other`, barRects.every((rect, index) => barRects.every((other, otherIndex) => index === otherIndex || rect.right <= other.left + 0.5 || other.right <= rect.left + 0.5 || rect.bottom <= other.top || other.bottom <= rect.top)), JSON.stringify(barRects));
  check(`${tag}: app bar controls stay inside the viewport`, barRects.every((rect) => rect.left >= -0.5 && rect.right <= width + 0.5), JSON.stringify(barRects));

  // ---- app bar content --------------------------------------------------------
  check(`${tag}: app bar has Files, Search, Edit/Read and Menu controls`, await Promise.all([
    page.getByRole('button', { name: 'Open files' }).count(),
    page.getByRole('button', { name: 'Search or command…' }).count(),
    page.locator('.toolbar-edit').count(),
    page.getByRole('button', { name: 'Menu' }).count(),
  ]).then((counts) => counts.every((value) => value === 1)));
  check(`${tag}: desktop Back/Forward/Settings buttons are not in the app bar`, (await page.locator('.app-toolbar').getByRole('button', { name: /^(Go back|Go forward|Open settings)$/ }).count()) === 0);
  const editLabel = await page.locator('.toolbar-edit').getAttribute('aria-label');
  check(`${tag}: edit toggle keeps its Read/Edit accessible name`, /^(Read — switch to reading view|Edit — switch to visual editing)$/.test(editLabel ?? ''), editLabel ?? '');
  const title = await page.evaluate(() => {
    const name = document.querySelector('.app-bar-name');
    const style = getComputedStyle(name);
    return { text: name.textContent.trim(), weight: Number(style.fontWeight), size: parseFloat(style.fontSize), ellipsis: style.textOverflow, upper: style.textTransform, spacing: style.letterSpacing, badge: document.querySelector('.app-bar-badge')?.textContent?.trim() ?? '', subtitle: document.querySelector('.app-bar-subtitle') ? getComputedStyle(document.querySelector('.app-bar-subtitle')).display : 'none' };
  });
  check(`${tag}: title is 17px semibold, one line with an ellipsis, sentence case`, title.size === 17 && title.weight >= 600 && title.ellipsis === 'ellipsis' && title.upper === 'none' && title.spacing === 'normal', JSON.stringify(title));
  check(`${tag}: title shows how many documents are open`, title.badge === String(count), JSON.stringify(title));
  if (portrait) check(`${tag}: portrait title has a muted subtitle line`, title.subtitle !== 'none', JSON.stringify(title));

  // ---- bottom bar -----------------------------------------------------------------
  const tabNames = await page.locator('.view-switcher [role=tab]').allTextContents();
  check(`${tag}: view switcher is ${portrait ? 'Render | Source' : 'Render | Source | Split'}`, tabNames.map((text) => text.trim()).join('|') === (portrait ? 'Render|Source' : 'Render|Source|Split'), tabNames.join('|'));
  check(`${tag}: view switcher keeps its tablist semantics`, (await page.getByRole('tablist', { name: 'View mode' }).count()) === 1 && (await page.locator('.view-switcher [role=tab][aria-selected=true]').count()) === 1);
  const tabSizes = await undersizedControls(page, ['.view-switcher'], 44);
  check(`${tag}: view switcher segments are >= 44px`, tabSizes.count === (portrait ? 2 : 3) && tabSizes.offenders.length === 0, JSON.stringify(tabSizes));
  const bar = await page.evaluate(() => ({
    version: [...document.querySelectorAll('.status-version, .status-meta, .status-live')].some((element) => element.getClientRects().length > 0),
    live: document.querySelector('.status-message')?.getAttribute('aria-live') ?? '',
  }));
  check(`${tag}: version, line/char counts and the status dot are not shown on a phone`, !bar.version, JSON.stringify(bar));
  check(`${tag}: status message stays an aria-live region`, bar.live === 'polite');

  // ---- Files drawer ---------------------------------------------------------------
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 450);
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
    return { upper: headingStyle?.textTransform, spacing: headingStyle?.letterSpacing, rowHeight: row?.getBoundingClientRect().height ?? 0, hasChips: document.querySelectorAll('.left-sidebar .depth-control').length };
  });
  check(`${tag}: drawer section headers are sentence case without letter-spacing`, drawerStyle.upper === 'none' && drawerStyle.spacing === 'normal', JSON.stringify(drawerStyle));
  check(`${tag}: drawer rows are >= 52px`, drawerStyle.rowHeight >= 51.5, JSON.stringify(drawerStyle));
  await shot(page, `${tag}-drawer-files`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  check(`${tag}: Escape closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 400);
  await page.getByRole('button', { name: 'Collapse left sidebar' }).tap(); await settle(page, 350);
  check(`${tag}: the close icon closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 400);
  await page.touchscreen.tap(width - 6, Math.round(height / 2)); await settle(page, 350);
  check(`${tag}: tapping the scrim closes the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden');
  check(`${tag}: collapsed drawers are hidden from assistive technology (visibility: hidden)`, await page.evaluate(() => ['.left-sidebar', '.right-sidebar'].every((selector) => getComputedStyle(document.querySelector(selector)).visibility === 'hidden')));

  // ---- system Back ------------------------------------------------------------------
  const guarded = () => page.evaluate(() => Boolean(history.state?.markdownDesktopOverlay));
  check(`${tag}: no history entry is held while nothing is open`, !(await guarded()));
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 400);
  check(`${tag}: an open drawer holds one history entry`, await guarded());
  await page.goBack(); await settle(page, 400);
  check(`${tag}: system Back closes the Files drawer and stays in the app`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'hidden' && await page.locator('.app-shell').count() === 1);
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 450);
  await page.goBack(); await settle(page, 400);
  check(`${tag}: system Back closes the Menu sheet first`, (await page.locator('dialog[open].bottom-sheet').count()) === 0);
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 400);
  await page.keyboard.press('Escape'); await settle(page, 400);
  check(`${tag}: closing with Escape releases the unused history entry`, !(await guarded()));

  // ---- Menu sheet --------------------------------------------------------------------
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 450);
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  check(`${tag}: Menu sheet opens`, await sheet.isVisible());
  for (const name of SHEET_ROWS) {
    check(`${tag}: Menu offers "${name}"`, (await sheet.getByRole('button', { name: new RegExp(`^${name}`) }).count()) >= 1);
  }
  const sheetBox = await rectOf(page, 'dialog.bottom-sheet');
  check(`${tag}: Menu sheet stays inside the viewport and scrolls its body`, sheetBox.left >= -0.5 && sheetBox.right <= width + 0.5 && sheetBox.top >= -0.5 && sheetBox.bottom <= height + 0.5 && await page.evaluate(() => ['auto', 'scroll'].includes(getComputedStyle(document.querySelector('dialog.bottom-sheet .sheet-body')).overflowY)), JSON.stringify(sheetBox));
  const rows = await page.evaluate(() => [...document.querySelectorAll('dialog.bottom-sheet .nav-sheet-row')].map((row) => { const rect = row.getBoundingClientRect(); return { h: rect.height, w: rect.width }; }));
  check(`${tag}: Menu rows are full width and >= 52px high`, rows.length >= SHEET_ROWS.length - 1 && rows.every((row) => row.h >= 51.5 && row.w >= Math.min(width, 560) - 40), JSON.stringify(rows.slice(0, 3)));
  const headingStyle = await page.evaluate(() => { const style = getComputedStyle(document.querySelector('dialog.bottom-sheet .nav-sheet-heading')); return { upper: style.textTransform, spacing: style.letterSpacing, size: parseFloat(style.fontSize) }; });
  check(`${tag}: Menu section headers are 12px sentence case`, headingStyle.upper === 'none' && headingStyle.spacing === 'normal' && headingStyle.size === 12, JSON.stringify(headingStyle));
  check(`${tag}: Menu Forward is disabled before any navigation`, await sheet.getByRole('button', { name: 'Forward' }).isDisabled());
  const info = await sheet.locator('.nav-sheet-info').innerText();
  check(`${tag}: Menu reports line count, character count and version`, /Lines\s*\d+/.test(info) && /Characters\s*[\d,]+/.test(info) && /Version\s*v?\d/.test(info), info.replace(/\s+/g, ' '));
  await shot(page, `${tag}-menu`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  check(`${tag}: Escape closes the Menu sheet`, (await page.locator('dialog[open].bottom-sheet').count()) === 0);

  // Inspect
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Inspect/ }).tap(); await settle(page, 450);
  check(`${tag}: Menu → Inspect closes the sheet and opens the Inspect drawer`, (await page.locator('dialog[open].bottom-sheet').count()) === 0 && (await page.evaluate(() => getComputedStyle(document.querySelector('.right-sidebar')).visibility)) === 'visible');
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
  // Only one drawer at a time: the palette shortcut toggles the other drawer.
  await page.keyboard.press('Control+k'); await page.locator('.palette').waitFor(); await page.keyboard.type('Toggle Left'); await page.keyboard.press('Enter'); await settle(page, 450);
  const exclusive = await page.evaluate(() => ({ left: getComputedStyle(document.querySelector('.left-sidebar')).visibility, right: getComputedStyle(document.querySelector('.right-sidebar')).visibility }));
  check(`${tag}: only one drawer is open at a time`, exclusive.left === 'visible' && exclusive.right === 'hidden', JSON.stringify(exclusive));
  await page.keyboard.press('Escape'); await settle(page, 400);
  check(`${tag}: Escape closes whichever drawer is open`, await page.evaluate(() => ['.left-sidebar', '.right-sidebar'].every((selector) => getComputedStyle(document.querySelector(selector)).visibility === 'hidden')));

  // Settings and Files from the menu
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Settings/ }).tap(); await settle(page, 450);
  const settings = await rectOf(page, 'dialog.settings-modal');
  check(`${tag}: Menu → Settings opens the Settings dialog inside the viewport`, settings && settings.left >= 0 && settings.right <= width + 0.5 && settings.top >= 0 && settings.bottom <= height + 0.5, JSON.stringify(settings));
  await page.keyboard.press('Escape'); await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Files/ }).tap(); await settle(page, 450);
  check(`${tag}: Menu → Files opens the Files drawer`, (await page.evaluate(() => getComputedStyle(document.querySelector('.left-sidebar')).visibility)) === 'visible');
  await page.keyboard.press('Escape'); await settle(page, 350);

  // Copy source reports through the status line
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Copy source/ }).tap(); await settle(page, 400);
  const message = await page.evaluate(() => { const element = document.querySelector('.status-message'); const rect = element.getBoundingClientRect(); return { text: element.textContent.trim(), width: rect.width, quiet: document.querySelector('.bottom-bar').classList.contains('quiet') }; });
  check(`${tag}: a real status message is shown in the bottom bar`, message.text.length > 0 && message.width > 40 && !message.quiet, JSON.stringify(message));
  const statusFits = await page.evaluate(() => { const rect = document.querySelector('.status-bar').getBoundingClientRect(); const view = document.querySelector('.view-switcher').getBoundingClientRect(); return rect.left >= view.right - 0.5 && rect.right <= innerWidth + 0.5; });
  check(`${tag}: the status line stays beside the view switcher on one line`, statusFits);
  await shot(page, `${tag}-status`);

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

  // ---- Reader focus from the menu ------------------------------------------------------------
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 400);
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Focus reader/ }).tap(); await settle(page, 500);
  const reader = await page.evaluate(() => ({ bar: Boolean(document.querySelector('.reader-fullscreen-bar')), scrollWidth: document.documentElement.scrollWidth, inner: innerWidth }));
  check(`${tag}: Menu → Focus reader enters reader focus without overflow`, reader.bar && reader.scrollWidth <= reader.inner, JSON.stringify(reader));
  const readerTargets = await undersizedControls(page, ['.reader-fullscreen-bar'], 40);
  check(`${tag}: reader focus controls are >= 40px`, readerTargets.offenders.length === 0, JSON.stringify(readerTargets));
  await shot(page, `${tag}-reader`);
  await page.locator('#reader-fullscreen-exit').tap(); await settle(page, 400);
  check(`${tag}: exiting reader focus restores the app bar`, (await page.locator('.reader-fullscreen-bar').count()) === 0 && await page.locator('.app-toolbar').isVisible());
}

/** Welcome state (no document, recent files present). */
export async function runWelcomeShell({ page, tag, orientation, width, height, check, shot }) {
  const portrait = orientation === 'portrait';
  const metrics = await pageMetrics(page);
  check(`${tag}: data-layout is ${portrait ? 'compact' : 'short'}`, metrics.layout === (portrait ? 'compact' : 'short'), metrics.layout);
  check(`${tag}: no horizontal overflow`, metrics.scrollWidth <= metrics.innerWidth && metrics.bodyScrollWidth <= metrics.innerWidth, JSON.stringify(metrics));
  check(`${tag}: no tab strip and no restore chips`, (await page.locator('.document-tabs-bar, .sidebar-restore').count()) === 0);
  check(`${tag}: app bar shows the app name without an Edit toggle`, (await page.locator('.app-bar-name').textContent()).trim() === 'Markdown' && (await page.locator('.toolbar-edit').count()) === 0);
  const toolbar = await rectOf(page, '.app-toolbar');
  check(`${tag}: app bar is ${portrait ? 56 : 48}px`, near(toolbar.height, portrait ? 56 : 48), `${toolbar.height}`);
  const bottomShown = await page.evaluate(() => getComputedStyle(document.querySelector('.bottom-bar')).display !== 'none');
  check(`${tag}: no bottom bar when there is nothing to switch and nothing to say`, !bottomShown);
  const targets = await undersizedControls(page, ['.app-toolbar'], 44);
  check(`${tag}: app bar controls are >= 44px`, targets.offenders.length === 0, JSON.stringify(targets));
  await page.getByRole('button', { name: 'Open files' }).tap(); await settle(page, 450);
  const rows = await page.evaluate(() => [...document.querySelectorAll('.left-sidebar .recent-sidebar-item')].map((row) => ({ h: row.getBoundingClientRect().height, text: row.textContent.trim() })));
  check(`${tag}: Files drawer lists "Open file" plus the recent files as 52px rows`, rows.length >= 2 && rows[0].text.startsWith('Open file') && rows.every((row) => row.h >= 51.5), JSON.stringify(rows));
  const text = await page.locator('.left-sidebar').innerText();
  check(`${tag}: recent files show a name and a short folder line, never a path`, !/\//.test(text), text.replace(/\s+/g, ' ').slice(0, 160));
  check(`${tag}: no Search tab or folder chrome without a workspace`, (await page.locator('.left-sidebar #left-search-tab, .left-sidebar .depth-control, .left-sidebar .recent-sidebar-open').evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).length)) === 0);
  const drawerTargets = await undersizedControls(page, ['.left-sidebar'], 44);
  check(`${tag}: drawer controls are >= 44px`, drawerTargets.offenders.length === 0, JSON.stringify(drawerTargets));
  await shot(page, `${tag}-drawer`);
  await page.keyboard.press('Escape'); await settle(page, 350);
  await page.getByRole('button', { name: 'Menu' }).tap(); await settle(page, 450);
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  check(`${tag}: Menu without a document offers only app actions`, (await sheet.getByRole('button', { name: /^(Open file|Recent|Settings|Files)/ }).count()) === 4 && (await sheet.getByRole('button', { name: /^Copy source/ }).count()) === 0);
  await shot(page, `${tag}-menu`);
  await page.keyboard.press('Escape'); await settle(page, 300);
}
