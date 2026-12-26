#!/usr/bin/env node
// ./scripts/readme_media.mjs
/**
 * The pictures for the README, from the real app and the real renderer with made-up documents.
 *
 *   pnpm docs:media [dir]      writes PNG files (default: src-tauri/target/readme-media)
 *
 * They become the .webp files in docs/media, see docs/media/README.md.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectRoot, withViteChromium } from './lib/browser.mjs';
import { startRenderBridge } from './lib/render-bridge.mjs';

const out = resolve(process.argv[2] ?? join(projectRoot, 'src-tauri/target/readme-media'));
mkdirSync(out, { recursive: true });

const NORWAY = `# Norway in spring

Two nights in Oslo, then the train over the mountains to **Bergen**. Book the window seats on the left side.

- [x] Train tickets
- [ ] Rain jackets
- [ ] Ferry to Balestrand

| Day | Where | Notes |
| --- | --- | --- |
| 1 | Oslo | Opera house roof |
| 3 | Flåm | Train down the valley |
| 4 | Bergen | Fish market |

> [!TIP]
> The morning train is quieter and the light is better.

\`\`\`mermaid
graph LR
  Oslo --> Flåm --> Bergen --> Home
\`\`\`

## Costs

Four days for two people, with $4 \\times 140 = 560$ for the rooms.
`;

/** Path, first heading, beginning, tags, hours ago. @type {[string, string, string, string[], number][]} */
const DOCUMENTS = [
  ['Travel/Norway in spring.slate', 'Norway in spring', 'Two nights in Oslo, then the train over the mountains to Bergen.', ['travel', 'family'], 0.4],
  ['Work/Weekly notes.md', 'Weekly notes', 'Agreed to move the launch to the second week of March. Sam writes the summary.', ['work'], 3],
  ['Recipes/Lentil soup.md', 'Lentil soup', 'Red lentils, cumin, a tin of tomatoes and a squeeze of lemon at the end.', ['recipe', 'quick'], 5],
  ['House/Kitchen shelves.slate', 'Kitchen shelves', 'Oak boards, 28 cm deep. Measure the wall again before ordering the brackets.', ['house', 'idea'], 22],
  ['Work/Launch checklist.md', 'Launch checklist', 'Release notes, screenshots, the support page and a test on an old phone.', ['work'], 26],
  ['Garden/Garden plan.md', 'Garden plan', 'Beds, dates and what to plant where. Beans go next to the fence this year.', ['garden'], 30],
  ['Reading/Notes on slow travel.md', 'Notes on slow travel', 'Why the train is part of the trip, and three routes worth the extra day.', ['reading', 'travel'], 49],
  ['Recipes/Sourdough.md', 'Sourdough', 'Feed the starter in the evening, mix at eight, fold every half hour.', ['recipe'], 52],
  ['Work/Interview questions.md', 'Interview questions', 'Ask about the last thing they changed their mind on, and leave room for theirs.', ['work'], 75],
  ['House/Paint colours.md', 'Paint colours', 'North room: something warm. The sample on the door frame dries much lighter.', ['house'], 98],
  ['Travel/Packing list.md', 'Packing list', 'Rain jackets, chargers, the good umbrella and a book each.', ['travel'], 120],
  ['Ideas.md', 'Ideas', 'A calendar made of photos. A walk that visits every bridge in town.', ['idea'], 150],
];

/** Runs in the page: answers the commands that show documents and backups. @param {{documents: typeof DOCUMENTS, home: boolean}} given */
function simulate({ documents, home }) {
  const now = Math.floor(Date.now() / 1000);
  const modified = (/** @type {number} */ hours) => now - Math.round(hours * 3600);
  const paths = documents.map(([path]) => path);
  const folders = [...new Set(paths.filter((path) => path.includes('/')).map((path) => path.split('/')[0]))].sort();
  const node = (/** @type {string} */ relativePath, /** @type {any[] | null} */ children) => ({ id: relativePath || 'root', name: relativePath.split('/').at(-1) || 'My documents', relativePath, isDirectory: Boolean(children), children: children ?? [] });
  const root = node('', [...folders.map((folder) => node(/** @type {string} */ (folder), paths.filter((path) => path.startsWith(`${folder}/`)).map((path) => node(path, null)))), ...paths.filter((path) => !path.includes('/')).map((path) => node(path, null))]);
  const workspace = { id: 'w', name: 'My documents', displayPath: '/simulated/My documents', root, warnings: [], indexing: false, indexedFiles: paths.length, scanDepth: 4 };
  const result = (/** @type {number} */ minutes, /** @type {number} */ sent) => ({ outcome: { type: 'done' }, finishedAt: Date.now() - minutes * 60_000, succeededAt: Date.now() - minutes * 60_000, sent, fetched: 0, deletedHere: 0, deletedThere: 0, conflicts: [], skipped: [], skippedTotal: 0, total: 412 });
  const place = { user: 'sam', protection: 'encrypted', allowInsecure: false, hasSecret: true, source: '', auto: true, wifiOnly: false, running: null };
  const places = [
    { ...place, id: 'nas', name: 'Home NAS', kind: 'smb', address: 'nas.local', folder: '/documents/Slate', mode: 'backup', result: result(4, 3) },
    { ...place, id: 'server', name: 'Server at the office', kind: 'sftp', address: 'files.example.com', folder: '/home/sam/notes', mode: 'sync', result: result(11, 1) },
  ];
  /** @type {any} */
  let internals;
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set(value) {
      const original = value.invoke;
      value.invoke = async (/** @type {string} */ command, /** @type {any} */ args = {}) => {
        if (command === 'get_recent_documents' || command === 'validate_recent_document_paths') return home ? paths.slice(0, 6).map((path) => `C:/Users/sam/Documents/${path}`) : original(command, args);
        if (command === 'get_recent_previews') return home ? documents.slice(0, 6).map(([path, title, excerpt, , hours]) => ({ path: `C:/Users/sam/Documents/${path}`, title, excerpt, modified: modified(hours), missing: false })) : original(command, args);
        if (command === 'reopen_last_workspace' || command === 'refresh_workspace') return workspace;
        if (command === 'list_library') return {
          files: documents.map(([relativePath, title, excerpt, tags, hours]) => ({ relativePath, title, excerpt, tags, modified: modified(hours), size: 2400 })),
          folders, groupsError: '', truncated: false, indexing: false,
          groups: [{ id: 'g1', name: 'This week', files: paths.slice(0, 4) }, { id: 'g2', name: 'Weekend', files: paths.slice(5, 8) }],
        };
        if (command === 'places_list') return { hasFolders: true, hasWifiChoice: false, inBackground: false, hasGoogle: false, hasIcloud: false, places };
        return original(command, args);
      };
      internals = value;
    },
  });
}

const bridge = startRenderBridge();
try {
  await withViteChromium(async ({ browser, origin }) => {
    /** @param {{query?: string, theme?: 'light' | 'dark', phone?: boolean}} [options] */
    async function open({ query = '', theme = 'light', phone = false } = {}) {
      const context = await browser.newContext(phone
        ? { viewport: { width: 393, height: 830 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: theme }
        : { viewport: { width: 1440, height: 900 }, colorScheme: theme });
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
      await page.exposeFunction('nativeRender', bridge.render);
      await page.addInitScript((text) => { /** @type {any} */ (window).fixtureSource = text; /** @type {any} */ (window).fixtureName = { title: 'Norway in spring', path: 'C:/Users/sam/Documents/Travel/Norway in spring.slate' }; }, NORWAY);
      await page.addInitScript(simulate, { documents: DOCUMENTS, home: query.includes('home') });
      await page.goto(`${origin}/scripts/fixtures/app-review.html${query}`);
      return page;
    }
    /** @param {import('playwright').Page} page @param {string} name @param {string} [part] */
    const shot = async (page, name, part) => {
      // A short notice about the opened folder would hide part of the page.
      const notice = page.getByRole('button', { name: /^Dismiss/ });
      if (await notice.count()) await notice.first().click().catch(() => undefined);
      await page.getByText('12 documents in My documents').waitFor({ state: 'hidden' });
      await page.mouse.move(2, 400);
      await page.waitForTimeout(900);
      const clip = part ? await page.locator(part).boundingBox() : null;
      await page.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) });
      await page.context().close();
      console.log(name);
    };
    /** @param {import('playwright').Page} page */
    const documentReady = async (page) => {
      await page.locator('.markdown-view-shell').first().waitFor();
    };
    /** @param {import('playwright').Page} page @param {boolean} phone */
    const write = async (page, phone) => {
      if (phone) await page.getByRole('button', { name: 'Write on the page' }).tap();
      else await page.keyboard.press('Control+e');
      await page.locator('.cm-live .cm-content').waitFor();
      if (!phone) await page.locator('.cm-live svg', { hasText: 'Bergen' }).first().waitFor();
    };

    await Promise.all([
      ...(/** @type {const} */ (['light', 'dark'])).map(async (theme) => {
        const page = await open({ query: '?home', theme });
        await page.locator('.home').waitFor();
        await shot(page, `${theme}-theme`);
      }),
      (async () => {
        const page = await open({ theme: 'dark' });
        await documentReady(page);
        await write(page, false);
        // The caret out of the heading, whose # would show.
        await page.locator('.cm-live .cm-line', { hasText: 'on the left side' }).click();
        await shot(page, 'writing-dark');
      })(),
      (async () => {
        const page = await open({ theme: 'light' });
        await documentReady(page);
        await page.getByText('Split', { exact: true }).first().click();
        await page.locator('.cm-content').first().waitFor();
        await page.locator('.markdown-view svg', { hasText: 'Bergen' }).first().waitFor();
        await shot(page, 'split-light');
      })(),
      (async () => {
        const page = await open({ query: '?workspace', theme: 'dark' });
        await page.locator('.file-tree [role="treeitem"]').first().waitFor();
        await page.getByRole('button', { name: 'Open the library' }).click();
        await page.locator('.lib-row').first().waitFor();
        await shot(page, 'library-dark');
      })(),
      (async () => {
        const page = await open({ query: '?workspace', theme: 'light' });
        await page.locator('.file-tree [role="treeitem"]').first().waitFor();
        await page.getByRole('button', { name: 'Open the library' }).click();
        await page.getByRole('button', { name: 'Backup and sync…' }).click();
        await page.locator('dialog.settings-modal #places-heading').waitFor();
        await shot(page, 'backup-light', 'dialog.settings-modal');
      })(),
    ]);
    await Promise.all([
      (async () => {
        const page = await open({ query: '?home', phone: true, theme: 'dark' });
        await page.locator('.home').waitFor();
        await shot(page, 'phone-1');
      })(),
      (async () => {
        const page = await open({ phone: true, theme: 'light' });
        await documentReady(page);
        await shot(page, 'phone-2');
      })(),
      (async () => {
        const page = await open({ query: '?workspace', phone: true, theme: 'dark' });
        await page.getByRole('button', { name: 'Library', exact: true }).tap();
        await page.locator('.lib-row').first().waitFor();
        await shot(page, 'phone-3');
      })(),
    ]);
  });
} finally {
  bridge.close();
}
