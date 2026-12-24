export default {
  schemaVersion: 1,
  project: {
    name: 'markdown-desktop',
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
            await page.locator('.toolbar-edit').first().waitFor();
            if (await page.getByRole('button', { name: 'Switch to visual editing' }).count()) await page.getByRole('button', { name: 'Switch to visual editing' }).click();
            // "Show source" lives in the document header's Actions menu (not a top-level button).
            await page.getByRole('button', { name: 'Document actions', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Show source', exact: true }).click();
            await page.locator('.cm-content').waitFor();
          }, steps: [{ action: 'waitForTimeout', milliseconds: 300 }],
        },
        { name: 'recovery-dialog', path: '/scripts/fixtures/app-review.html?recovery=1', steps: [{ action: 'expectVisible', selector: '.recovery-modal' }] },
        {
          name: 'shutdown-dialog', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await page.locator('.markdown-view p').first().waitFor();
            await page.locator('.toolbar-edit').first().waitFor();
            if (await page.getByRole('button', { name: 'Switch to visual editing' }).count()) await page.getByRole('button', { name: 'Switch to visual editing' }).click();
            const paragraph = page.locator('.markdown-view p[data-visual-editable="true"]').first();
            await paragraph.fill('Unsaved accessibility fixture.');
            await page.locator('.document-header').click({ position: { x: 4, y: 4 } });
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
            await page.locator('.welcome-recent-list button').first().waitFor();
            await page.keyboard.press('Control+k');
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
            await page.keyboard.press('Control+k');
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
            await page.keyboard.press('Control+k');
            await page.locator('.palette-input input').fill('Show Files');
            await page.keyboard.press('Enter');
            await page.locator('[role="tree"]').first().waitFor();
            await page.getByRole('button', { name: /^Sort files/ }).click();
            await page.getByRole('menu', { name: 'Sort files' }).waitFor();
            await page.evaluate(() => { document.querySelector('.file-tree')?.setAttribute('style', 'visibility:hidden'); });
          }, steps: [],
        },
        { name: 'welcome', path: '/', steps: [] },
        {
          name: 'welcome-light-theme',
          path: '/',
          setup: async (page) => page.evaluate(() => {
            document.documentElement.dataset.theme = 'light';
          }),
          steps: [],
        },
        {
          name: 'about-dialog',
          path: '/',
          setup: async (page) => {
            await page.mouse.click(600, 400, { button: 'right' });
            await page.getByRole('menuitem', { name: /About Markdown Desktop/ }).click();
            await page.locator('#about-dialog').waitFor();
            await page.waitForTimeout(400); // let the 160ms pop-in settle so axe measures final colours
          },
          steps: [],
        },
        {
          name: 'close-tab-dialog', path: '/scripts/fixtures/app-review.html',
          setup: async (page) => {
            await page.locator('.markdown-view p').first().waitFor();
            await page.locator('.toolbar-edit').first().waitFor();
            if (await page.getByRole('button', { name: 'Switch to visual editing' }).count()) await page.getByRole('button', { name: 'Switch to visual editing' }).click();
            const paragraph = page.locator('.markdown-view p[data-visual-editable="true"]').first();
            await paragraph.fill('Unsaved accessibility fixture.');
            await page.locator('.document-header').click({ position: { x: 4, y: 4 } });
            await page.locator('.document-tab.active .tab-close').click({ force: true });
            await page.locator('#close-tab-dialog').waitFor();
            await page.waitForTimeout(400);
          }, steps: [],
        },
        {
          name: 'command-palette',
          path: '/',
          steps: [
            { action: 'click', selector: '.command-trigger' },
            { action: 'expectVisible', selector: '.palette' },
          ],
        },
        {
          name: 'settings-light-theme',
          path: '/',
          setup: async (page) => page.evaluate(() => {
            document.documentElement.dataset.theme = 'light';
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
      ],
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
