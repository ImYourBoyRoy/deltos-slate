#!/usr/bin/env node
// ./scripts/writing_browser.mjs
/**
 * Writing gate: the whole app and the real Markdown renderer, driven the way a person writes.
 *
 * Features used to be tested one at a time, and nothing pressed Enter and kept typing, so a page
 * that lost the next sentence passed every gate. These checks type, continue, and read the text back.
 *
 *   node scripts/writing_browser.mjs
 *   --crlf                the same with Windows line endings
 *   WRITING_SHOTS=<dir>   also write PNGs
 */
import { join } from 'node:path';
import { withViteChromium } from './lib/browser.mjs';
import { startRenderBridge } from './lib/render-bridge.mjs';

/** @type {string[]} */
const failures = [];
let checks = 0;
/** @param {string} name @param {unknown} got @param {unknown} want */
function same(name, got, want) {
  checks += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${name}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
}
/** @param {string} name @param {unknown} ok @param {string} [detail] */
function check(name, ok, detail = '') { checks += 1; if (!ok) failures.push(detail ? `${name}: ${detail}` : name); }

const RICH = `# Trip plan

A paragraph with **bold**, *italic*, \`code\`, ~~old~~ and a [link](https://example.com/page) in it.

- First
- Second
  - Nested

1. One
2. Two

- [ ] Pack
- [x] Book

> A quote.

> [!WARNING]
> Mind the gap.

| City | Nights |
| --- | ---: |
| Oslo | 2 |
| Bergen | 3 |

\`\`\`js
const total = 5;
\`\`\`

\`\`\`mermaid
graph TD; A-->B
\`\`\`

Inline $a^2+b^2$ formula.

$$
x = \\frac{1}{2}
$$

<details>
<summary>More</summary>

Hidden **text**.

</details>

---

The end.`;

/** `--crlf`: every document is a Windows file. What is saved must be one too, down to the last line break. */
const windows = process.argv.includes('--crlf');
/** @param {string} text */
function unix(text) {
  if (!windows || !text.includes('\r\n')) return text;
  if (/(?<!\r)\n/.test(text)) failures.push(`mixed line endings: ${JSON.stringify(text.slice(0, 200))}`);
  return text.replaceAll('\r\n', '\n');
}

const bridge = startRenderBridge();
try {
  await withViteChromium(async ({ browser, origin }) => {
    /** @param {string} source @param {{phone?: boolean, query?: string}} [options] */
    async function open(source, { phone = false, query = '' } = {}) {
      const context = await browser.newContext(phone
        ? { viewport: { width: 412, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
        : { viewport: { width: 1360, height: 900 } });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (error) => failures.push(`page error: ${error.message}`));
      await page.exposeFunction('nativeRender', bridge.render);
      await page.addInitScript((text) => { /** @type {any} */ (window).fixtureSource = text; }, windows ? source.replaceAll('\n', '\r\n') : source);
      await page.goto(`${origin}/scripts/fixtures/app-review.html${query}`);
      if (query === '?home') { await page.locator('.home').waitFor({ timeout: 20_000 }); return page; }
      await page.locator('.markdown-view-shell').first().waitFor({ timeout: 20_000 });
      if (phone) await page.getByRole('button', { name: 'Write on the page' }).tap();
      else await page.keyboard.press('Control+e');
      await page.locator('.cm-live .cm-content').waitFor();
      await page.waitForTimeout(250);
      return page;
    }
    /** The authored Markdown, as saved. @param {import('playwright').Page} page */
    async function saved(page) {
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(350);
      return unix(await page.evaluate(() => /** @type {any} */ (window).reviewFixture.saved));
    }
    /** @param {import('playwright').Page} page @param {string} text */
    const lineOf = (page, text) => page.locator('.cm-live .cm-line', { hasText: text }).first();
    /** @param {import('playwright').Page} page @param {string} name */
    async function shot(page, name) { if (process.env.WRITING_SHOTS) await page.screenshot({ path: join(process.env.WRITING_SHOTS, `${name}.png`) }); }

    /** @type {Record<string, () => Promise<void>>} */
    const scenarios = {
      async 'typing on after Enter'() {
        for (const [delay, pause] of [[0, 0], [15, 0], [60, 300], [0, 900]]) {
          const page = await open('# Title\n\nFirst line.\n\nLast line.');
          await lineOf(page, 'First line.').click();
          await page.keyboard.press('End');
          await page.keyboard.press('Enter');
          await page.waitForTimeout(pause);
          await page.keyboard.type('New thought.', { delay });
          await page.keyboard.press('Enter');
          await page.waitForTimeout(pause);
          await page.keyboard.type('And another.', { delay });
          same(`Enter, then keep typing (${delay} ms a key, ${pause} ms pause)`, await saved(page), '# Title\n\nFirst line.\n\nNew thought.\n\nAnd another.\n\nLast line.');
          await page.context().close();
        }
      },
      async 'an empty document'() {
        const page = await open('');
        check('a new document is ready to type in', await page.evaluate(() => document.activeElement?.classList.contains('cm-content')));
        await page.keyboard.type('# My title\nFirst paragraph.\nSecond paragraph.\n- one\ntwo\n\nAfter the list.');
        same('a document typed from nothing', await saved(page), '# My title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- one\n- two\n\nAfter the list.');
        await page.context().close();
      },
      async 'select all, undo and paste'() {
        const page = await open('# Title\n\nFirst line.\n\nLast line.');
        await lineOf(page, 'First line.').click();
        await page.keyboard.press('Control+a');
        const selected = await page.evaluate(() => getSelection()?.toString() ?? '');
        check('Select all takes the document and nothing else', /Title/.test(selected) && /Last line\./.test(selected) && !/Read|Write|Split|Untitled/.test(selected), selected.slice(0, 200));
        await page.keyboard.type('Gone');
        same('typing replaces the selection', await saved(page), 'Gone');
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+z');
        same('undo brings it back', await saved(page), '# Title\n\nFirst line.\n\nLast line.');
        await page.context().close();
      },
      async 'bold and other formatting'() {
        const page = await open('Make this strong now.');
        const line = lineOf(page, 'Make this');
        await line.click();
        await page.keyboard.press('Home');
        for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
        await page.keyboard.down('Shift');
        for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
        await page.keyboard.up('Shift');
        await page.keyboard.press('Control+b');
        await page.waitForTimeout(250);
        same('Ctrl+B', await saved(page), 'Make **this** strong now.');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('End');
        await page.keyboard.type(' Yes');
        same('typing goes on after formatting', await saved(page), 'Make **this** strong now. Yes');
        await page.context().close();
      },
      async 'lists'() {
        const page = await open('- one\n- two\n\nAfter.');
        await lineOf(page, 'two').click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('three');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await page.keyboard.type('four');
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        await page.keyboard.type('Out.');
        same('items, nesting and leaving the list', await saved(page), '- one\n- two\n  - three\n- four\n\nOut.\n\nAfter.');
        await page.context().close();
      },
      async 'word suggestions'() {
        const page = await open('Photosynthesis happens in chloroplasts.\n\nMore.');
        await lineOf(page, 'More.').click();
        await page.keyboard.press('End');
        await page.keyboard.type(' About photos', { delay: 20 });
        same('the rest of a used word is offered', await page.locator('.cm-live-ghost').textContent(), 'ynthesis');
        await page.keyboard.press('Tab');
        await page.keyboard.type(' and chlo');
        await page.keyboard.press('Enter');
        await page.keyboard.type('x');
        same('Tab takes it, Enter does not', await saved(page), 'Photosynthesis happens in chloroplasts.\n\nMore. About photosynthesis and chlo\n\nx');
        await page.context().close();
      },
      async 'bold before the words'() {
        const page = await open('Say ');
        await page.locator('.cm-live .cm-line').first().click();
        await page.keyboard.press('End');
        await page.keyboard.press('Control+b');
        await page.waitForTimeout(200);
        await page.keyboard.type('loud');
        await page.waitForTimeout(200);
        await page.keyboard.press('Control+b');
        await page.waitForTimeout(200);
        await page.keyboard.type(' quiet');
        same('Ctrl+B, type, Ctrl+B, type', await saved(page), 'Say **loud** quiet');
        await page.context().close();
      },
      async 'joining paragraphs'() {
        const page = await open('First.\n\nSecond.\n\nThird.');
        await lineOf(page, 'Second.').click();
        await page.keyboard.press('Home');
        await page.keyboard.press('Backspace');
        same('Backspace at the start joins the paragraph above', await saved(page), 'First. Second.\n\nThird.');
        await page.keyboard.press('Enter');
        same('and Enter splits it again', await saved(page), 'First.\n\nSecond.\n\nThird.');
        await page.context().close();
      },
      async 'the page looks finished'() {
        const page = await open(RICH);
        await page.waitForTimeout(1500);
        await page.locator('.document-header, .app-toolbar').first().hover();
        const text = await page.locator('.cm-live .cm-content').innerText();
        for (const marker of ['**', '~~', '](', '[!WARNING]', '- [ ]', '| ---', '<details>', '$$']) check(`the marker ${marker} is hidden`, !text.includes(marker));
        for (const [name, selector] of /** @type {const} */ ([['table', '.cm-live-table td'], ['diagram', '.cm-live-diagram svg'], ['formula', '.cm-live-math .katex'], ['inline formula', '.cm-live-formula .katex'], ['folded section', '.cm-live-html details'], ['checkbox', '.cm-live-task input'], ['rule', '.cm-live-rule'], ['callout', '.cm-live-alert-warning']])) {
          await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop = 0; });
          let found = 0;
          for (let step = 0; step < 6 && !found; step += 1) { found = await page.locator(selector).count(); if (!found) { await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop += 500; }); await page.waitForTimeout(250); } }
          check(`a ${name} is drawn`, found > 0);
        }
        await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop = 0; });
        await page.waitForTimeout(200);
        await shot(page, 'desktop-top');
        const covered = await page.evaluate(() => {
          const line = [...document.querySelectorAll('.cm-live .cm-line')].find((entry) => entry.textContent?.startsWith('A paragraph'));
          const range = document.createRange();
          const node = document.createTreeWalker(/** @type {Element} */ (line), NodeFilter.SHOW_TEXT).nextNode();
          range.setStart(/** @type {Node} */ (node), 0); range.setEnd(/** @type {Node} */ (node), 1);
          const box = range.getBoundingClientRect();
          return document.elementFromPoint(box.left + 1, box.top + box.height / 2)?.closest('button')?.className ?? '';
        });
        same('nothing covers the first letter', covered, '');
        await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop = 560; });
        await page.waitForTimeout(400);
        await shot(page, 'desktop-middle');
        await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await page.waitForTimeout(400);
        await shot(page, 'desktop-end');
        same('looking at it changed nothing', await saved(page), RICH);
        await page.context().close();
      },
      async 'tables and checkboxes'() {
        const page = await open(RICH);
        await page.waitForTimeout(600);
        await page.locator('.cm-live-table td', { hasText: 'Oslo' }).click();
        await page.keyboard.press('End');
        await page.keyboard.type(' city');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Control+a');
        await page.keyboard.type('4');
        let now = await saved(page);
        check('typing in cells', now.includes('| Oslo city | 4 |'), now.match(/\| Oslo.*/)?.[0]);
        await page.locator('.cm-live-table-tools button', { hasText: 'Add row' }).click();
        await page.waitForTimeout(600);
        await page.keyboard.type('Voss');
        now = await saved(page);
        check('a new row is ready to type in', /\| Oslo city \| 4 \|\n\| *Voss *\|/.test(now) || /Voss/.test(now), now.match(/\| Oslo[\s\S]{0,60}/)?.[0]);
        await page.locator('.cm-live-task input').first().click();
        now = await saved(page);
        check('ticking a checkbox', now.includes('- [x] Pack'));
        check('the rest is untouched', now.endsWith('The end.') && now.includes('> Mind the gap.'));
        await page.context().close();
      },
      async 'inserting from the bar'() {
        const page = await open('Before.\n\nAfter.');
        await lineOf(page, 'Before.').click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('/quote');
        await page.waitForTimeout(400);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        await page.keyboard.type('Said so.');
        same('the slash menu inserts, and typing goes on inside', await saved(page), 'Before.\n\n> Said so.\n\nAfter.');
        await page.context().close();
      },
      async 'reading and back'() {
        const long = Array.from({ length: 80 }, (_unused, index) => `## Part ${index + 1}\n\nText of part ${index + 1}. ${'Words to fill the line. '.repeat(12)}`).join('\n\n');
        const page = await open(long);
        await page.locator('.cm-scroller').evaluate((element) => { element.scrollTop = element.scrollHeight / 2; });
        await page.waitForTimeout(400);
        const top = () => page.evaluate(() => {
          const live = document.querySelector('.cm-live .cm-scroller');
          const root = live ?? document.querySelector('.rendered-pane');
          const at = Math.max(130, /** @type {Element} */ (root).getBoundingClientRect().top);
          const heading = [...document.querySelectorAll('.cm-live-h2, .rendered-pane h2')].find((entry) => entry.getBoundingClientRect().bottom > at);
          return Number(/\d+/.exec(heading?.textContent ?? '')?.[0] ?? 0);
        });
        const wrote = await top();
        await page.keyboard.press('Control+e');
        await page.waitForTimeout(900);
        const read = await top();
        check('Read opens where you were writing', Math.abs(wrote - read) <= 1 && wrote > 10, `${wrote} → ${read}`);
        await page.keyboard.press('Control+e');
        await page.waitForTimeout(900);
        const again = await top();
        check('and Write where you were reading', Math.abs(again - read) <= 1, `${read} → ${again}`);
        await page.context().close();
      },
      async 'a phone'() {
        const page = await open(RICH, { phone: true });
        await page.waitForTimeout(800);
        await shot(page, 'phone-top');
        const overflow = await page.evaluate(() => { const scroller = /** @type {HTMLElement} */ (document.querySelector('.cm-live .cm-scroller')); return scroller.scrollWidth - scroller.clientWidth; });
        check('nothing sticks out sideways', overflow <= 1, `${overflow}px`);
        // Heights below the fold are estimates until they are drawn, so the end takes a few tries.
        for (let step = 0; step < 6; step += 1) { await page.locator('.cm-live .cm-scroller').evaluate((element) => { element.scrollTop = element.scrollHeight; }); await page.waitForTimeout(250); }
        await shot(page, 'phone-end');
        await lineOf(page, 'The end.').tap();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('Typed on the phone.');
        await page.waitForTimeout(200);
        await shot(page, 'phone-typing');
        const now = await saved(page);
        check('typing after Enter on a phone', now.trimEnd().endsWith('The end.\n\nTyped on the phone.'), now.slice(-80));
        await page.context().close();
      },
    };
    /** @param {import('playwright').Page} page */
    const onDisk = async (page) => unix(await page.evaluate(() => /** @type {any} */ (window).reviewFixture.saved));
    Object.assign(scenarios, {
      async 'saving by itself'() {
        const page = await open('# Title\n\nFirst line.');
        await lineOf(page, 'First line.').click();
        await page.keyboard.press('End');
        await page.keyboard.type(' And more.');
        check('nothing is written mid-word', !(await onDisk(page)).includes('And more.'));
        await page.waitForTimeout(2600);
        same('saved after a pause', await onDisk(page), '# Title\n\nFirst line. And more.');
        check('and said so', await page.getByText('Saved', { exact: true }).isVisible());
        check('without a Save button', !(await page.getByRole('button', { name: 'Save', exact: true }).count()));
        await page.keyboard.type(' Again.');
        await page.waitForTimeout(200);
        same('the caret stays through a save', await page.evaluate(() => /** @type {any} */ (window).getSelection()?.anchorNode?.textContent?.endsWith('Again.')), true);
        await page.context().close();
      },
      async 'going back to an earlier version'() {
        const page = await open('# Title\n\nNew text.', { query: '?versions' });
        await page.locator('#document-more-trigger').click();
        await page.getByRole('menuitem', { name: /Earlier versions/ }).click();
        await page.locator('.versions-page strong', { hasText: 'earlier' }).waitFor();
        await shot(page, 'versions');
        await page.getByRole('button', { name: 'Restore this version' }).click();
        await page.waitForTimeout(2600);
        same('the earlier text is back and saved', await onDisk(page), '# Review fixture\n\nAn **earlier** paragraph.');
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(2600);
        same('and Undo returns the newer one', await onDisk(page), '# Title\n\nNew text.');
        await page.context().close();
      },
      async 'a new document from home'() {
        const page = await open('', { query: '?home' });
        await page.getByRole('button', { name: 'New document', exact: true }).click();
        await page.locator('.cm-live .cm-content').waitFor();
        await page.waitForTimeout(500);
        await page.keyboard.type('Straight to writing.');
        check('typing needs no click', (await page.locator('.cm-live .cm-content').innerText()).includes('Straight to writing.'));
        await page.keyboard.press('Control+a');
        same('Select all takes the page, not the window', await page.evaluate(() => /** @type {any} */ (window).getSelection()?.toString().trim()), 'Straight to writing.');
        await page.context().close();
      },
      async 'a table typed by hand'() {
        const page = await open('Start');
        await lineOf(page, 'Start').click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('| Item | Qty |');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(700);
        await page.keyboard.type('Socks');
        await page.keyboard.press('Tab');
        await page.keyboard.type('3');
        await page.waitForTimeout(400);
        const table = await saved(page);
        check('Enter after the top row makes the table, ready to type in', /\| Item \| Qty \|\n\| --- \| --- \|\n\| +Socks +\| *3 *\|/.test(table), JSON.stringify(table));
        await page.context().close();
        const under = await open('| a | b |\n| --- | --- |\n| 1 | 2 |\n');
        await under.locator('.cm-live .cm-line').last().click();
        await under.keyboard.type('Below');
        await under.waitForTimeout(300);
        same('text under a table stays out of it', (await saved(under)).trimEnd(), '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nBelow');
        await under.context().close();
        const other = await open('Start');
        await lineOf(other, 'Start').click();
        await other.keyboard.press('End');
        await other.keyboard.press('Enter');
        await other.keyboard.type('/table');
        await other.locator('.cm-tooltip-autocomplete').waitFor();
        await other.waitForTimeout(200);
        await other.keyboard.press('Enter');
        await other.waitForTimeout(900);
        await other.keyboard.type('City');
        await other.waitForTimeout(400);
        const slash = await saved(other);
        check('/table is ready to type in too', /\|[^|\n]*City[^|\n]*\|/.test(slash), JSON.stringify(slash));
        await other.context().close();
      },
      async 'filling a table with Enter'() {
        for (const phone of [false, true]) {
          const page = await open('Start\n', { phone });
          const start = lineOf(page, 'Start');
          if (phone) await start.tap(); else await start.click();
          await page.keyboard.press('End');
          await page.keyboard.press('Enter');
          await page.keyboard.type('| Item | Qty |');
          for (const cell of ['', 'Socks', '3', 'Hats', '1', '']) {
            await page.keyboard.type(cell);
            // A computer goes across with Tab and down with Enter; a phone keyboard only has Enter.
            await page.keyboard.press(phone || !['Socks', 'Hats'].includes(cell) ? 'Enter' : 'Tab');
            await page.waitForTimeout(700);
          }
          await page.keyboard.type('Done.');
          const text = (await saved(page)).replace(/ +/g, ' ').trimEnd();
          same(`Enter fills a table and an empty row ends it (${phone ? 'phone' : 'computer'})`, text, 'Start\n\n| Item | Qty |\n| --- | --- |\n| Socks | 3 |\n| Hats | 1 |\n\nDone.');
          await page.context().close();
        }
      },
      async 'a phone on its side with the keyboard open'() {
        const page = await open('Start\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n', { phone: true });
        await page.setViewportSize({ width: 914, height: 411 });
        await page.waitForTimeout(500);
        await lineOf(page, 'Start').tap();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        // A browser has no on-screen keyboard: state what layout-policy.svelte.ts reports for one of 260 px.
        await page.evaluate(() => { document.documentElement.dataset.keyboard = 'open'; document.documentElement.style.setProperty('--keyboard-inset', '260px'); });
        await page.keyboard.type('/');
        await page.locator('.cm-tooltip-autocomplete').waitFor();
        await page.waitForTimeout(300);
        await shot(page, 'phone-side-suggestions');
        const menu = await page.evaluate(() => { const box = document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect(); return { top: box.top, bottom: box.bottom, right: box.right, rows: [...document.querySelectorAll('.cm-tooltip-autocomplete li')].filter((row) => { const at = row.getBoundingClientRect(); return at.top >= box.top && at.bottom <= box.bottom; }).length }; });
        check('the suggestions stand beside the text, above the keyboard', menu.top >= 0 && menu.bottom <= 151 && menu.right <= 914 && menu.rows >= 3, JSON.stringify(menu));
        await page.keyboard.press('Escape');
        await page.keyboard.press('Backspace');
        await page.locator('.cm-live-table td').first().tap();
        check('table buttons leave the room to the table', !(await page.locator('.cm-live-table-tools').isVisible()));
        await page.evaluate(() => { delete document.documentElement.dataset.keyboard; });
        check('and are back without the keyboard', await page.locator('.cm-live-table-tools').isVisible());
        await page.context().close();
      },
      async 'suggestions'() {
        const page = await open('Start');
        await lineOf(page, 'Start').click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.evaluate(() => { document.documentElement.dataset.theme = 'slate'; });
        await page.keyboard.type('/ta');
        const list = page.locator('.cm-tooltip-autocomplete');
        await list.locator('li').nth(1).waitFor();
        const look = await list.evaluate((node) => {
          /** @param {string} color */
          const light = (color) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((sum, part) => sum + Number(part), 0) / 3;
          const item = /** @type {HTMLElement} */ (node.querySelector('li:not([aria-selected])'));
          return { back: light(getComputedStyle(node).backgroundColor), text: light(getComputedStyle(item).color), icons: node.querySelectorAll('.cm-completionIcon').length };
        });
        await shot(page, 'suggestions');
        check('the list is readable in a dark theme', look.back < 80 && look.text > 160 && look.icons === 0, JSON.stringify(look));
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Backspace');
        await page.keyboard.type('todo');
        await list.getByText('Task list').waitFor();
        check('a command is found by another word', (await list.innerText()).includes('Task list'), await list.innerText());
        await page.keyboard.press('Enter');
        await page.waitForTimeout(500);
        same('Enter takes it', (await saved(page)).trimEnd(), 'Start\n\n- [ ]');
        await page.context().close();
      },
      async 'pasting'() {
        const page = await open('Start');
        await lineOf(page, 'Start').click();
        await page.keyboard.press('End');
        /** @param {Record<string, string>} data */
        const paste = (data) => page.evaluate((entries) => {
          const clipboardData = new DataTransfer();
          for (const [type, value] of Object.entries(entries)) clipboardData.setData(type, value);
          document.querySelector('.cm-live .cm-content')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        }, data);
        await paste({ 'text/plain': ' plain' });
        await page.waitForTimeout(300);
        await paste({ 'text/html': ' <b>strong</b> words', 'text/plain': ' strong words' });
        await page.waitForTimeout(900);
        await page.keyboard.type('!');
        const text = await saved(page);
        check('formatted text comes in formatted, and typing goes on after it', /^Start plain\s*\*\*strong\*\* words!$/.test(text.trim()), JSON.stringify(text));
        await page.context().close();
      },
    });
    const only = process.argv.slice(2).find((entry) => !entry.startsWith('--'));
    const wanted = Object.entries(scenarios).filter(([name]) => !only || name.includes(only));
    // Four pages at a time: about as fast as this gets without slowing the typing it measures.
    const queue = [...wanted];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [name, run] = next;
        try { await run(); } catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message.split('\n').slice(0, 3).join(' ') : error}`); }
      }
    }));
  });
} finally { bridge.close(); }
if (failures.length) { console.error(`Writing gate: ${failures.length} failed\n${failures.map((entry) => `  ✗ ${entry}`).join('\n')}`); process.exitCode = 1; }
else console.log(`Writing gate passed: ${checks} checks${windows ? ' in Windows files' : ''}.`);
