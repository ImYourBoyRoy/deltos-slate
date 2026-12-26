#!/usr/bin/env node
/**
 * Opening documents of other apps, in the real shell with the app's real renderer and simulated IPC.
 * The converters themselves are covered by the Rust tests in src-tauri/src/convert.
 * `--shots <dir>` also writes screenshots.
 */
import assert from 'node:assert/strict';
import { withViteChromium } from './lib/browser.mjs';
import { startRenderBridge } from './lib/render-bridge.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined;
const LINK = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
const REFUSED = 'Google wants you to sign in, so this document is not shared by link. In Google Docs, choose Share and set it to “Anyone with the link”, or use File > Download > Microsoft Word and open that file here.';
const rows = Array.from({ length: 40 }, (_row, index) => `| ${index + 1} | Item ${index} | 2026-03-${String((index % 28) + 1).padStart(2, '0')} | $${index * 12}.50 | ${index}% |`);
const info = {
  documentId: 'untitled:converted', name: 'Garden plan.docx', kind: 'Word document', title: 'Garden plan for the spring and the early summer',
  markdown: `# Garden plan\n\nBeds, **dates** and what to plant where. See [the shop](https://example.com/).\n\n- [x] Order timber\n- [ ] Ask Sam\n  - about the fence\n\n## Costs\n\n| # | What | Date | Price | Done |\n| ---: | --- | --- | ---: | ---: |\n${rows.join('\n')}\n`,
  notes: ['One chart was left out.', 'Comments were left out.', 'Headers and footers were left out.'],
};

/** Runs in the page: answer the import commands before the shell's simulated bridge sees them. */
function simulateImport({ info, link, google, refused }) {
  let internals;
  const calls = [];
  Object.assign(window, { convertCalls: calls });
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    get: () => internals,
    set(value) {
      const original = value.invoke;
      value.invoke = async (command, args = {}) => {
        if (/convert|import/.test(command)) calls.push([command, args]);
        if (command === 'startup_paths') return [{ token: 'import-token', kind: 'import' }];
        if (command === 'convert_import') return google ? { type: 'google', name: 'Budget', link } : { type: 'document', ...info };
        if (command === 'convert_google_link') {
          if (calls.filter(([name]) => name === 'convert_google_link').length === 1) throw { kind: 'Message', detail: refused };
          return info;
        }
        if (command === 'save_converted') return null;
        if (command === 'discard_converted') return undefined;
        if (command === 'open_converted') return original('create_untitled_document', { source: info.markdown });
        return original(command, args);
      };
      internals = value;
    },
  });
}

/** Runs in the page: what sticks out, is too small for a finger, or is covered. */
function measure(touch) {
  const dialog = document.querySelector('dialog[open]');
  const box = dialog.getBoundingClientRect();
  return {
    layout: document.documentElement.dataset.layout ?? 'desktop',
    fits: box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 && dialog.scrollWidth <= dialog.clientWidth + 1,
    small: touch ? [...dialog.querySelectorAll('button, summary, input[type="url"]')].filter((item) => item.getBoundingClientRect().height < 43.5).map((item) => item.getAttribute('aria-label') || item.textContent || item.tagName) : [],
    tall: [...dialog.querySelectorAll('.dlg-actions button')].filter((item) => item.getBoundingClientRect().height > 60).map((item) => item.textContent),
    hidden: [...dialog.querySelectorAll('.dlg-actions button')].filter((item) => {
      const at = item.getBoundingClientRect();
      return !item.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2));
    }).map((item) => item.textContent),
  };
}

const bridge = startRenderBridge();
try {
  await withViteChromium(async ({ browser, origin }) => {
    const screens = [
      { name: 'desktop', width: 1200, height: 800, theme: 'light', layout: 'desktop', google: false },
      { name: 'desktop-dark', width: 1200, height: 800, theme: 'dark', layout: 'desktop', google: true },
      { name: 'phone', width: 360, height: 740, theme: 'light', layout: 'compact', google: true },
      { name: 'phone-dark', width: 360, height: 740, theme: 'dark', layout: 'compact', google: false },
      { name: 'landscape', width: 740, height: 360, theme: 'light', layout: 'short', google: true },
    ];
    for (const { name, width, height, theme, layout, google } of screens) {
      const phone = layout !== 'desktop';
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme === 'dark' ? 'dark' : 'light', hasTouch: phone, isMobile: phone });
      const page = await context.newPage();
      /** @type {string[]} */
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.exposeFunction('nativeRender', bridge.render);
      await page.addInitScript(simulateImport, { info, link: LINK, google, refused: REFUSED });
      await page.goto(`${origin}/scripts/fixtures/app-review.html`);
      /** @param {string} part */
      const shot = async (part) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${part}.png` }); };
      /** @param {string} command */
      const calls = async (command) => (await page.evaluate(() => window.convertCalls)).filter(([found]) => found === command);
      /** @param {string} part */
      const checkLayout = async (part) => {
        const found = await page.evaluate(measure, phone);
        if (phone) assert.equal(found.layout, layout, name);
        assert.ok(found.fits, `${name} ${part}: the dialog fits`);
        assert.deepEqual(found.small, [], `${name} ${part}: touch targets`);
        assert.deepEqual(found.tall, [], `${name} ${part}: buttons keep their height`);
        assert.deepEqual(found.hidden, [], `${name} ${part}: every action is visible`);
      };

      if (google) {
        const dialog = page.getByRole('dialog', { name: /Budget/ });
        await dialog.waitFor();
        await page.waitForTimeout(300);
        await shot('google');
        await checkLayout('google');
        assert.equal((await calls('convert_google_link')).length, 0, 'nothing is sent before the button');
        await dialog.getByRole('button', { name: 'Get it from Google' }).click();
        await dialog.getByRole('alert').waitFor();
        await shot('google-refused');
        await checkLayout('google-refused');
        await dialog.getByRole('button', { name: 'Get it from Google' }).click();
      }

      const dialog = page.getByRole('dialog', { name: info.title });
      await dialog.locator('.convert-page table').waitFor();
      await page.waitForTimeout(400);
      await shot('page');
      await checkLayout('page');
      assert.equal(await dialog.getByRole('button', { name: 'Save as Slate' }).evaluate((node) => node === document.activeElement), true, `${name}: the main action has the focus`);
      if (phone) await dialog.locator('summary').first().click();
      await dialog.getByText(info.notes[2]).waitFor();
      await shot('notes');
      await checkLayout('notes');
      await dialog.getByRole('button', { name: 'Save as Slate' }).click();
      await page.waitForFunction(() => window.convertCalls.some(([command]) => command === 'save_converted'));
      assert.deepEqual((await calls('save_converted'))[0][1], { documentId: info.documentId, format: 'slate' });
      if (name === 'phone-dark') {
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal((await calls('discard_converted')).length, 1);
      } else {
        await dialog.getByRole('button', { name: 'Just read it' }).click();
        await dialog.waitFor({ state: 'detached' });
        await page.locator('.markdown-view table').first().waitFor();
        await shot('read');
      }
      assert.deepEqual(errors, [], name);
      await context.close();
      console.log(`ok ${name}`);
    }
  });
} finally { bridge.close(); }
console.log('Opening documents of other apps: every check passed.');
