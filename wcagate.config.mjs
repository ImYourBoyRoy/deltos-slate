/** Open the writing page and leave an edit that is not saved yet. */
async function writeUnsaved(page) {
  await page.locator('.markdown-view p').first().waitFor();
  await page.keyboard.press('Control+e');
  await page.locator('.cm-live .cm-content').waitFor();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' Unsaved accessibility fixture.');
}

/**
 * WCAGate opens its scenes side by side in one browser profile, so a scene in Write mode would change how the
 * others open. Each scene gets its own settings, with automatic saving off: some are about unsaved edits.
 */
async function ownSettings(page) {
  await page.addInitScript(() => {
    const values = new Map([['markdown-native-autosave', 'false']]);
    Object.defineProperty(window, 'localStorage', { value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); },
      removeItem: (key) => { values.delete(key); },
      clear: () => { values.clear(); },
    } });
  });
  await page.reload();
}

export default {
  schemaVersion: 1,
  project: {
    name: 'deltos-slate',
    root: '.',
  },
  profile: 'wcag22-aa',
  outputDirectory: 'wcag-audit',
  adapters: [
    {
      id: 'frontend-browser-mode',
      type: 'playwright-axe',
      // Vite binds host:false → localhost (::1). Prefer localhost over 127.0.0.1.
      baseURL: 'http://localhost:1420',
      browser: 'chromium',
      scenarios: [
        { name: 'opened-document', path: '/scripts/fixtures/app-review.html', steps: [{ action: 'expectVisible', selector: '.markdown-view p:first-of-type' }, { action: 'waitForTimeout', milliseconds: 300 }] },
        {
          name: 'source-editor', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await page.locator('.markdown-view p').first().waitFor();
            await page.getByRole('tab', { name: 'Raw', exact: true }).click();
            await page.locator('.cm-content').waitFor();
          }, steps: [{ action: 'waitForTimeout', milliseconds: 300 }],
        },
        {
          name: 'writing-page', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => { await writeUnsaved(page); await page.waitForTimeout(400); }, steps: [],
        },
        {
          name: 'writing-suggestions', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await writeUnsaved(page);
            await page.keyboard.press('Enter');
            await page.keyboard.type('/');
            await page.locator('.cm-tooltip-autocomplete').waitFor();
            await page.waitForTimeout(300);
          }, steps: [],
        },
        {
          name: 'home-with-recents', path: '/scripts/fixtures/app-review.html?home',
          setup: async (page) => { await page.locator('.home-cards button').first().waitFor(); await page.waitForTimeout(300); }, steps: [],
        },
        { name: 'recovery-dialog', path: '/scripts/fixtures/app-review.html?recovery=1', steps: [{ action: 'expectVisible', selector: '.recovery-modal' }] },
        {
          name: 'shutdown-dialog', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await writeUnsaved(page);
            await page.evaluate(() => window.reviewFixture.emit('shutdown-request'));
            await page.locator('#shutdown-dialog').waitFor();
          }, steps: [],
        },
        // Reader surfaces: the continue offer, a folded section with its toggle, and the shortcut list.
        {
          name: 'reader-continue-and-folds', path: '/scripts/fixtures/reader-fixture.html?read=1&saved=route:2:0.2:0.62',
          setup: async (page) => {
            await page.locator('.markdown-view h1').first().waitFor();
            if (await page.getByRole('button', { name: 'Done' }).count()) await page.getByRole('button', { name: 'Done' }).click();
            await page.locator('.reader-continue').waitFor();
            // Keyboard route: focus the toggle and press Enter (a pointer click would also select the block).
            await page.locator('.markdown-view h2 .heading-fold').first().focus();
            await page.keyboard.press('Enter');
            await page.locator('.markdown-view h2[data-fold="collapsed"]').first().waitFor();
          }, steps: [],
        },
        {
          name: 'reader-shortcuts-dialog', path: '/scripts/fixtures/reader-fixture.html?read=1',
          setup: async (page) => {
            await page.locator('.markdown-view h1').first().waitFor();
            if (await page.getByRole('button', { name: 'Done' }).count()) await page.getByRole('button', { name: 'Done' }).click();
            await page.locator('.markdown-view h1').waitFor();
            await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
            await page.keyboard.press('?');
            await page.locator('#reader-shortcuts-dialog').waitFor();
          }, steps: [],
        },
        // Library surfaces: Quick Open with a highlighted fuzzy match, Open Recent with a Pinned group and a stale pin, and the tree sort menu beside pinned rows.
        {
          name: 'quick-open-dialog', path: '/scripts/fixtures/reader-fixture.html?read=1&ws=1',
          setup: async (page) => {
            await page.locator('.markdown-view h1').first().waitFor();
            await page.keyboard.press('Control+p');
            await page.locator('#quick-open-dialog').waitFor();
            await page.locator('#quick-open-input').fill('apimd');
            await page.locator('#quick-open-dialog [role="option"]').first().waitFor();
          }, steps: [],
        },
        {
          name: 'recent-dialog-pinned', path: '/scripts/fixtures/reader-fixture.html?welcome=1&recent=10&pinned=1,3&stale=1',
          setup: async (page) => {
            await page.locator('.home-cards button').first().waitFor();
            await page.keyboard.press('Control+Shift+P');
            await page.locator('.palette-input input').fill('Open Recent');
            await page.keyboard.press('Enter');
            await page.getByRole('dialog', { name: 'Open recent Markdown files' }).waitFor();
            await page.getByRole('group', { name: 'Pinned Markdown files' }).waitFor();
          }, steps: [],
        },
        {
          name: 'tree-pinned', path: '/scripts/fixtures/reader-fixture.html?read=1&ws=1',
          setup: async (page) => {
            await page.locator('.markdown-view h1').first().waitFor();
            await page.keyboard.press('Control+Shift+P');
            await page.locator('.palette-input input').fill('Show Files');
            await page.keyboard.press('Enter');
            await page.locator('[role="tree"]').first().waitFor();
            await page.locator('[role="tree"] [data-node-name="README.md"] .pin-toggle').click({ force: true });
          }, steps: [],
        },
        {
          // The popup menu necessarily floats over tree rows, which axe cannot evaluate underneath it; the rows are
          // covered by the tree-pinned scene, so they are hidden here and the menu itself is what is scanned.
          name: 'tree-sort-menu-open', path: '/scripts/fixtures/reader-fixture.html?read=1&ws=1',
          setup: async (page) => {
            await page.locator('.markdown-view h1').first().waitFor();
            await page.keyboard.press('Control+Shift+P');
            await page.locator('.palette-input input').fill('Show Files');
            await page.keyboard.press('Enter');
            await page.locator('[role="tree"]').first().waitFor();
            await page.getByRole('button', { name: /^Sort files/ }).click();
            await page.getByRole('menu', { name: 'Sort files' }).waitFor();
            await page.evaluate(() => { document.querySelector('.file-tree')?.setAttribute('style', 'visibility:hidden'); });
          }, steps: [],
        },
        // File management: templates, the row menu, rename, trash, export and cloud folders.
        ...[
          ['new-document-dialog', async (page) => { await page.keyboard.press('Control+Shift+N'); await page.getByRole('dialog', { name: 'New document' }).waitFor(); }],
          ['file-menu', async (page) => {
            await page.locator('[role="treeitem"][data-node-name="setup.md"]').click({ button: 'right' });
            await page.getByRole('menu', { name: 'Actions for setup.md' }).waitFor();
            // The menu floats over the tree, which other scenes cover.
            await page.evaluate(() => { document.querySelector('.file-tree')?.setAttribute('style', 'visibility:hidden'); });
          }],
          ['rename-dialog', async (page) => { await page.locator('[role="treeitem"][data-node-name="setup.md"]').focus(); await page.keyboard.press('F2'); await page.getByRole('dialog', { name: 'Rename setup.md' }).waitFor(); }],
          ['trash-dialog', async (page) => { await page.locator('[role="treeitem"][data-node-name="setup.md"]').focus(); await page.keyboard.press('Delete'); await page.getByRole('alertdialog').waitFor(); }],
          ['export-dialog', async (page) => {
            await page.locator('[role="treeitem"][data-node-name="README.md"]').click();
            await page.locator('.markdown-view p').first().waitFor();
            await page.keyboard.press('Control+Shift+E');
            await page.getByRole('dialog', { name: 'Export for offline use' }).waitFor();
          }],
          ['cloud-dialog', async (page) => { await page.getByRole('button', { name: 'Open from cloud storage' }).click(); await page.getByRole('dialog', { name: 'Open from cloud storage' }).waitFor(); }],
        ].map(([name, open]) => ({
          name, path: '/scripts/fixtures/app-review.html?workspace=1',
          setup: async (page) => {
            await page.locator('[role="treeitem"][data-node-name="setup.md"]').waitFor();
            await open(page);
            // Let the entrance animation finish, or axe reads half-faded colours.
            await page.waitForTimeout(400);
          }, steps: [],
        })),
        // The library with 60 documents: the list, a selection, the move and new-group dialogs, in a light and a dark theme.
        ...[
          ['library', 'mist', async () => {}],
          ['library-dark', 'slate', async () => {}],
          ['library-selected', 'slate', async (page) => { for (const row of [0, 1]) await page.locator('.lib-row .lib-open').nth(row).click({ modifiers: ['Control'] }); }],
          ['library-move', 'mist', async (page) => {
            await page.locator('.lib-row .lib-open').first().click({ modifiers: ['Control'] });
            await page.getByRole('button', { name: 'Move', exact: true }).click();
            await page.locator('#library-pick').waitFor();
          }],
          ['library-new-group', 'slate', async (page) => { await page.getByRole('button', { name: 'New group', exact: true }).click(); await page.locator('#library-name').waitFor(); }],
        ].map(([name, theme, open]) => ({
          name, path: '/scripts/fixtures/app-review.html?workspace=1&many=60',
          setup: async (page) => {
            await page.locator('[role="treeitem"]').first().waitFor();
            await page.evaluate((id) => { document.documentElement.dataset.theme = id; }, theme);
            await page.keyboard.press('Control+Shift+L');
            await page.locator('.lib-row').first().waitFor();
            await open(page);
            await page.waitForTimeout(450);
          }, steps: [],
        })),
        { name: 'home', path: '/', steps: [] },
        {
          name: 'home-light-theme',
          path: '/',
          setup: async (page) => page.evaluate(() => {
            document.documentElement.dataset.theme = 'mist';
          }),
          steps: [],
        },
        {
          name: 'about-dialog',
          path: '/',
          setup: async (page) => {
            await page.mouse.click(600, 400, { button: 'right' });
            await page.getByRole('menuitem', { name: /About Deltos Slate/ }).click();
            await page.locator('#about-dialog').waitFor();
            await page.waitForTimeout(400); // let the 160ms pop-in settle so axe measures final colours
          },
          steps: [],
        },
        {
          name: 'close-tab-dialog', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await writeUnsaved(page);
            await page.locator('.document-tab.active .tab-close').click({ force: true });
            await page.locator('#close-tab-dialog').waitFor();
            await page.waitForTimeout(400);
          }, steps: [],
        },
        {
          name: 'command-palette',
          path: '/',
          steps: [
            { action: 'press', selector: 'body', key: 'Control+Shift+P' },
            { action: 'expectVisible', selector: '.palette' },
          ],
        },
        {
          name: 'settings-light-theme',
          path: '/',
          setup: async (page) => page.evaluate(() => {
            document.documentElement.dataset.theme = 'mist';
          }),
          steps: [
            { action: 'click', selector: '[aria-label="Open settings"]' },
            { action: 'expectVisible', selector: '.settings-modal' },
          ],
        },
        {
          name: 'settings-dark-theme',
          path: '/',
          steps: [
            { action: 'click', selector: '[aria-label="Open settings"]' },
            { action: 'expectVisible', selector: '.settings-modal' },
          ],
        },
        {
          name: 'compact-window',
          path: '/',
          steps: [
            { action: 'setViewport', width: 900, height: 600 },
          ],
        },
      ].map((scenario) => ({ ...scenario, setup: async (page) => { await ownSettings(page); await scenario.setup?.(page); } })),
      runOnly: ['wcag2a', 'wcag21a', 'wcag22a', 'wcag2aa', 'wcag21aa', 'wcag22aa'],
      probes: {
        targetSizeEnhanced: { enabled: false, minimum: 44 },
        focusIndicatorReview: { enabled: true, maxTabs: 80 },
      },
    },
  ],
  gate: {
    failOnSeverities: ['critical', 'serious', 'moderate', 'minor'],
    failOnOutcomes: ['failed'],
    unresolvedOutcomes: ['cantTell', 'untested'],
    unresolvedEvidence: 'error',
    executionErrors: 'error',
    requireApplicableSurface: true,
  },
  reporters: [
    { type: 'console' },
    { type: 'json', file: 'latest.json' },
    { type: 'results', file: 'results.html' },
  ],
  suppressions: [
    ...[
      ['wcagate/runtime/focus-indicator-review', 'writing-page', 'The document text shows focus with the text caret. The probe hides the caret in its screenshots, so it cannot see it.'],
      ['wcagate/runtime/focus-indicator-review', 'writing-suggestions', 'The document text shows focus with the text caret. The probe hides the caret in its screenshots, so it cannot see it.'],
      ['axe/scrollable-region-focusable', 'writing-suggestions', 'The suggestion list is worked from the text with the arrow keys (aria-activedescendant), and the active row is scrolled into view. Focus stays in the text on purpose.'],
    ].map(([ruleId, routeOrScene, justification]) => ({
      ruleId, routeOrScene, justification,
      outcomes: ['failed'],
      owner: 'Deltos Slate project',
      ticket: 'A11Y-WRITING-PAGE',
      createdAt: '2026-12-25T15:00:00.000Z',
      expiresAt: '2027-06-25T15:00:00.000Z',
    })),
    {
      fingerprint: '7190eeab8156236bcc194768',
      ruleId: 'axe/color-contrast',
      outcomes: ['cantTell'],
      adapter: 'playwright-axe',
      routeOrScene: 'shutdown-dialog',
      justification: 'Manual AA contrast verified for #shutdown-description on the shutdown-dialog WCAGate scenario. The dialog panel is solid and the translucent backdrop remains outside the text surface; axe cannot compute the backdrop-filter composite reliably. See wcag-audit/manual-evidence.json → frost-glass-contrast. This suppression is limited to this known cantTell fingerprint and does not suppress failed contrast findings.',
      owner: 'Roy Dawson IV',
      ticket: 'A11Y-SHUTDOWN-1.1.2',
      createdAt: '2026-10-16T22:40:00.000Z',
      expiresAt: '2027-01-16T22:40:00.000Z',
    },
  ],
};
