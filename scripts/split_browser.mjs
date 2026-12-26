// ./scripts/split_browser.mjs
/**
 * Split view gate: two-way mirrored selection and linked scrolling, in real Chromium at 1440x900 with a
 * real mouse, against a real Rust-rendered frame (genuine source map, not a toy renderer).
 *
 * It renders `scripts/lib/split-sample.mjs` through the `frame_from_markdown_file` cargo test (LF and CRLF
 * variants), serves the frames to `scripts/fixtures/split-fixture.html` (the real app shell with simulated
 * IPC) and asserts, for the paper, ink and contrast-dark themes:
 *
 *  - layout: equal panes, a divider, line numbers and wrapping in the Raw pane;
 *  - Rendered -> Raw: a mouse drag in the rendered pane paints exactly that text (plain paragraphs) or a
 *    range containing it (headings, list items, task items, table cells, code lines, links, footnotes) in
 *    the Raw pane, in the mirror colour, within 100 ms of the mouse release and without taking focus;
 *  - Raw -> Rendered: a mouse drag in CodeMirror paints the same text in the rendered pane;
 *  - clearing: a click elsewhere removes the mirror;
 *  - mirror colours differ from the native selection and keep their contrast in each theme;
 *  - linked scrolling: wheel either pane and the other follows to the same source position (within a few
 *    source lines; the median is exact), both ends are reachable, the toggle (persisted through the
 *    settings boundary) makes the panes independent, and a resize keeps them aligned.
 *
 *   node scripts/split_browser.mjs [--keep] [--screenshots <dir>]      (pnpm smoke:split)
 */
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startViteServer, projectRoot } from './lib/browser.mjs';
import { spawnTool } from './lib/process.mjs';
import { splitSampleMarkdown } from './lib/split-sample.mjs';
import { contrastRatio, parseColor } from './check-theme-contrast.mjs';

const cli = parseArgs({ options: { keep: { type: 'boolean', default: false }, screenshots: { type: 'string' } } }).values;
const work = mkdtempSync(join(tmpdir(), 'split-gate-'));
const framesDir = join(work, 'frames');
mkdirSync(framesDir);

const failures = [];
const notes = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
  return Boolean(condition);
};

/** Render one sample through the real renderer into an MDRF frame. */
function renderFrame(stem, markdown) {
  const input = join(work, `${stem}.md`);
  writeFileSync(input, markdown);
  const result = spawnTool('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'frame_from_markdown_file', '--', '--ignored'], {
    cwd: projectRoot,
    env: { ...process.env, SPLIT_FRAME_IN: input, SPLIT_FRAME_OUT: framesDir },
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (result.status !== 0 || !existsSync(join(framesDir, `${stem}.bin`))) {
    throw new Error(`could not render the ${stem} frame:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
}

const THEMES = [
  { id: 'paper', strict: false },
  { id: 'ink', strict: false },
  { id: 'contrast-dark', strict: true },
];

function tidy() {
  if (!cli.keep) rmSync(work, { recursive: true, force: true });
}

try {
  renderFrame('split-sample', splitSampleMarkdown({ sections: 30 }));
  renderFrame('split-crlf', splitSampleMarkdown({ sections: 12, crlf: true }));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  tidy();
  process.exit(1);
}

const { chromium } = await import('playwright');
const { server, origin } = await startViteServer();
server.middlewares.use('/__bench', (request, response) => {
  const file = resolve(framesDir, decodeURIComponent((request.url ?? '/').slice(1)));
  if (!file.startsWith(framesDir) || !existsSync(file)) { response.statusCode = 404; response.end(); return; }
  createReadStream(file).pipe(response);
});
// Connect runs middleware in registration order; move ours ahead of Vite's SPA fallback.
server.middlewares.stack.unshift(server.middlewares.stack.pop());
const browser = await chromium.launch({ headless: true });

async function openSplit(frame, theme, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  await page.goto(`${origin}/scripts/fixtures/split-fixture.html?frame=${frame}&mode=split&theme=${theme}`);
  await page.locator('.rendered-pane .markdown-view h2').first().waitFor({ timeout: 60_000 });
  await page.locator('.cm-editor').waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => window.__splitGate?.positions && document.querySelector('.cm-line'), null, { timeout: 30_000 });
  await page.waitForTimeout(800);
  return { context, page, problems };
}

/**
 * Viewport rect (first/last client rect) of `probe` inside `selector`, scrolled into the pane first.
 * With `until`, the box runs from the start of `probe` to the end of the next text `until` (which may be in
 * another node, such as a link).
 */
async function textBox(page, selector, probe, { skip = 0, until = '' } = {}) {
  await page.evaluate(({ selector, probe, skip }) => {
    const root = document.querySelector(selector);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = skip;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = /** @type {Text} */ (node).data.indexOf(probe);
      if (at < 0) continue;
      if (remaining-- > 0) continue;
      node.parentElement.scrollIntoView({ block: 'center' });
      return;
    }
  }, { selector, probe, skip });
  await page.waitForTimeout(450);
  return page.evaluate(({ selector, probe, skip, until }) => {
    const root = document.querySelector(selector);
    const pane = document.querySelector(selector.includes('cm-') ? '.cm-scroller' : '.rendered-pane').getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = skip;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = /** @type {Text} */ (node).data.indexOf(probe);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + probe.length);
      if (until) {
        for (let next = node; next; next = walker.nextNode()) {
          const to = /** @type {Text} */ (next).data.indexOf(until, next === node ? at + probe.length : 0);
          if (to >= 0) { range.setEnd(next, to + until.length); break; }
        }
      }
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const first = rects[0];
      const last = rects[rects.length - 1];
      // Only a match that is on screen can be dragged with a real mouse.
      if (!first || first.top < pane.top + 4 || last.bottom > pane.bottom - 4) continue;
      if (remaining-- > 0) continue;
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
    }
    return null;
  }, { selector, probe, skip, until });
}

async function drag(page, box) {
  await page.mouse.move(box.x1, box.y1);
  await page.mouse.down();
  await page.mouse.move((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, { steps: 4 });
  await page.mouse.move(box.x2, box.y2, { steps: 4 });
  await page.mouse.up();
}

const mirrorText = (page) => page.evaluate(() => {
  const marks = [...document.querySelectorAll('.cm-content .cm-mirror-selection')]
    .filter((element) => !element.parentElement?.closest('.cm-mirror-selection'));
  return marks.map((element) => element.textContent).join('');
});
const renderedHighlightText = (page) => page.evaluate(() => {
  const highlight = CSS.highlights?.get('markdown-source-selection');
  return highlight ? [...highlight].map((range) => range.toString()).join('') : '';
});
const focusInEditor = (page) => page.evaluate(() => Boolean(document.activeElement?.closest('.cm-editor')));

/**
 * In-page stopwatch for mirroring latency: the time from the mouse release to the last change of either
 * pane's mirror paint (polled every animation frame, so it is not inflated by test-driver round trips).
 */
const installLatencyProbe = (page) => page.evaluate(() => {
  const state = { up: 0, changed: 0, signature: '' };
  window.__latency = state;
  document.addEventListener('mouseup', () => { state.up = performance.now(); }, true);
  const tick = () => {
    const highlight = CSS.highlights?.get('markdown-source-selection');
    const signature = `${[...document.querySelectorAll('.cm-content .cm-mirror-selection')].map((element) => element.textContent).join('|')}#${highlight ? [...highlight].map((range) => range.toString()).join('|') : ''}`;
    if (signature !== state.signature) { state.signature = signature; state.changed = performance.now(); }
    requestAnimationFrame(tick);
  };
  tick();
});
const mirrorLatency = (page) => page.evaluate(() => Math.max(0, Math.round(window.__latency.changed - window.__latency.up)));

async function waitFor(page, read, expected, timeout = 100) {
  const started = Date.now();
  for (;;) {
    const value = await read(page);
    if (expected(value)) return { value, ms: Date.now() - started };
    if (Date.now() - started > timeout) return { value, ms: Date.now() - started, timedOut: true };
    await page.waitForTimeout(5);
  }
}

/** A click in the Raw text collapses every selection (a click in the rendered pane would select its block). */
async function clearSelection(page) {
  // Not within a double-click interval of the drag that just ended (a click right after one is a multi-click).
  await page.waitForTimeout(450);
  await page.mouse.click(1000, 450);
  await page.waitForTimeout(150);
}

const positions = (page) => page.evaluate(() => window.__splitGate.positions());
const lineGap = (p) => Math.abs((p.renderedLine ?? 0) - (p.sourceLine ?? 0));

/** Selection mirroring in both directions, for one theme. */
async function selectionChecks(page, label, { crlf = false } = {}) {
  await installLatencyProbe(page);
  if (process.env.SPLIT_DEBUG) {
    await page.evaluate(() => {
      window.__log = [];
      const t0 = performance.now();
      for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'selectionchange']) {
        document.addEventListener(type, (/** @type {any} */ event) => window.__log.push(`${Math.round(performance.now() - t0)} ${type} ${event.target?.className?.toString?.().slice(0, 25) ?? ''} d=${event.detail ?? ''} x=${event.clientX ?? ''},${event.clientY ?? ''} sel=${getSelection().toString().slice(0, 15)}`), true);
      }
    });
  }
  const section = crlf ? 6 : 8;
  // Rendered -> Raw, character exact for plain text.
  const plain = 'jumps over the lazy dog';
  let box = await textBox(page, '.rendered-pane .markdown-view', plain, { skip: 0 });
  // The sample repeats; make sure we are on this section's paragraph (any repetition is equally valid).
  if (!check(box, `${label}: found "${plain}" in the rendered pane`)) return;
  await drag(page, box);
  const painted = await waitFor(page, mirrorText, (text) => text === plain);
  check(!painted.timedOut, `${label}: rendered drag painted exactly "${plain}" in Raw (got ${JSON.stringify(painted.value)})`);
  await page.waitForTimeout(200);
  const toRaw = await mirrorLatency(page);
  check(toRaw <= 100, `${label}: the Raw mirror settled ${toRaw} ms after the mouse release (budget 100 ms)`);
  notes.push(`${label}: rendered->raw mirror settled ${toRaw} ms after mouse release`);
  check(!(await focusInEditor(page)), `${label}: mirroring must not move focus into the Raw editor`);
  const native = await page.evaluate(() => getSelection().toString());
  check(native === plain, `${label}: the native rendered selection is kept (got ${JSON.stringify(native)})`);
  const inView = await page.evaluate(() => {
    const mark = document.querySelector('.cm-content .cm-mirror-selection');
    const frame = document.querySelector('.cm-scroller').getBoundingClientRect();
    const rect = mark?.getBoundingClientRect();
    return Boolean(rect && rect.top >= frame.top && rect.bottom <= frame.bottom);
  });
  check(inView, `${label}: the mirrored text is on screen in the Raw pane`);

  // Cleared.
  await clearSelection(page);
  const cleared = await waitFor(page, mirrorText, (text) => text === '', 300);
  check(!cleared.timedOut, `${label}: clearing the selection clears the Raw mirror (still ${JSON.stringify(cleared.value)})`);
  if (cleared.timedOut && process.env.SPLIT_DEBUG) {
    console.log('DEBUG', JSON.stringify(await page.evaluate(() => ({ pos: window.__splitGate && null, focus: document.activeElement?.className, sel: getSelection().toString().slice(0, 40), mapSel: [...document.querySelectorAll('.map-selected')].map((e) => e.textContent.slice(0, 30)) }))), JSON.stringify(await positions(page)));
    console.log((await page.evaluate(() => window.__log)).join('\n'));
    await page.screenshot({ path: process.env.SPLIT_DEBUG });
  }

  // Constructs: the mirror must contain the selected words.
  const probes = [
    [`Section ${section}: parallel`, 'heading'],
    [`Nested ${section}.1.1`, 'nested list item'],
    [`Task ${section}.2 open`, 'task item'],
    [`Step ${section}.two`, 'ordered item'],
    [`alpha-${section}`, 'table cell'],
    [`const section${section} =`, 'code fence line'],
    [`inline code ${section}`, 'text running into a link', { until: `link ${section}`, mirror: `inline code ${section}\`, a [link ${section}](https://example.com/${section})` }],
    // Released just beside the link instead of on it: the same text is selected.
    [`inline code ${section}`, 'text up to the edge of a link', { until: `link ${section}`, beyond: 3, mirror: `inline code ${section}\`, a [link ${section}](https://example.com/${section})` }],
    [`Quote ${section}: a block`, 'block quote'],
    [`Footnote text ${section}.`, 'footnote'],
    [`bold ${section}`, 'bold text'],
  ];
  for (const [probe, name, options = {}] of probes) {
    const target = await textBox(page, '.rendered-pane .markdown-view', probe, options);
    if (!check(target, `${label}: found ${name} "${probe}" in the rendered pane`)) continue;
    await drag(page, { ...target, x2: target.x2 + (options.beyond ?? 0) });
    const wanted = options.mirror ?? probe;
    const result = await waitFor(page, mirrorText, (text) => text.includes(wanted), 250);
    check(!result.timedOut, `${label}: ${name} "${wanted}" is inside the Raw mirror (got ${JSON.stringify(result.value.slice(0, 80))})`);
    await clearSelection(page);
  }

  // Raw -> Rendered.
  const rawProbe = 'quick brown fox';
  const rawBox = await textBox(page, '.cm-content', rawProbe);
  if (!check(rawBox, `${label}: found "${rawProbe}" in the Raw pane`)) return;
  await drag(page, rawBox);
  const shown = await waitFor(page, renderedHighlightText, (text) => text === rawProbe);
  check(!shown.timedOut, `${label}: Raw drag painted exactly "${rawProbe}" in the rendered pane (got ${JSON.stringify(shown.value)})`);
  await page.waitForTimeout(200);
  const toRendered = await mirrorLatency(page);
  check(toRendered <= 100, `${label}: the rendered mirror settled ${toRendered} ms after the mouse release (budget 100 ms)`);
  notes.push(`${label}: raw->rendered mirror settled ${toRendered} ms after mouse release`);
  check(await focusInEditor(page), `${label}: a drag in Raw keeps focus in Raw`);
  const afterRaw = await page.evaluate(() => ({ mirrors: document.querySelectorAll('.cm-mirror-selection').length, selected: document.querySelectorAll('.markdown-view .map-source-selected').length }));
  check(afterRaw.mirrors === 0, `${label}: a selection made in Raw is native there, not mirrored (${afterRaw.mirrors} mirror marks)`);
  check(afterRaw.selected > 0, `${label}: the matching rendered block gets its block cue`);
  await clearSelection(page);
  const gone = await waitFor(page, renderedHighlightText, (text) => text === '', 400);
  check(!gone.timedOut, `${label}: clearing the Raw selection clears the rendered mirror`);
}

function themeChecks(label, strict, data) {
  const mirror = parseColor(data.mirrorBg);
  const text = parseColor(data.mirrorText);
  const ratio = contrastRatio(text, mirror);
  check(ratio >= (strict ? 7 : 4.5), `${label}: mirror text on mirror background is ${ratio.toFixed(2)}:1`);
  check(data.mirrorBg !== data.selectionBg, `${label}: the mirror colour must differ from the native selection colour`);
  const cm = data.cmMark;
  if (cm) {
    check(cm.background === data.mirrorBgRgb, `${label}: CodeMirror paints the mirror with --mirror-selection-bg (${cm.background})`);
    check(cm.color === data.mirrorTextRgb, `${label}: CodeMirror mirror text uses --mirror-selection-text (${cm.color})`);
    check(/underline/.test(cm.decoration), `${label}: the mirror is underlined, so colour is not the only cue`);
  }
}

/** Wheel one pane, then compare where both panes are in the document. */
async function linkChecks(page, label) {
  const spread = [];
  for (const [pane, x] of [['rendered', 360], ['raw', 1080]]) {
    await page.mouse.move(x, 450);
    await page.mouse.wheel(0, -99999);
    await page.waitForTimeout(250);
    const start = await positions(page);
    check(start.renderedTop === 0 && start.sourceTop === 0, `${label}: wheeling ${pane} to the top brings both panes to the top (${start.renderedTop}, ${start.sourceTop})`);
    let seed = pane === 'rendered' ? 11 : 29;
    const next = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let index = 0; index < 14; index += 1) {
      await page.mouse.wheel(0, Math.round((next() - 0.35) * 2600));
      await page.waitForTimeout(230);
      const p = await positions(page);
      const max = await page.evaluate(() => { const r = document.querySelector('.rendered-pane'); return r.scrollHeight - r.clientHeight; });
      // The last half-screen eases both panes towards their own ends, so alignment there is by design looser.
      if (p.renderedTop < max - 500) spread.push(lineGap(p));
    }
    await page.mouse.wheel(0, 99999);
    await page.waitForTimeout(350);
    const end = await page.evaluate(() => {
      const r = document.querySelector('.rendered-pane');
      const c = document.querySelector('.cm-scroller');
      return { rendered: r.scrollHeight - r.clientHeight - r.scrollTop, raw: c.scrollHeight - c.clientHeight - c.scrollTop };
    });
    check(end.rendered <= 2 && end.raw <= 2, `${label}: wheeling ${pane} to the bottom brings both panes to their ends (${end.rendered}, ${end.raw} px short)`);
  }
  spread.sort((a, b) => a - b);
  const median = spread[spread.length >> 1];
  const within = spread.filter((gap) => gap <= 1).length / spread.length;
  const worst = spread[spread.length - 1];
  notes.push(`${label}: linked scroll line gap median ${median}, ${(within * 100).toFixed(0)}% within 1 line, worst ${worst} (${spread.length} samples)`);
  check(median <= 1, `${label}: median linked-scroll gap is ${median} lines`);
  check(within >= 0.7, `${label}: only ${(within * 100).toFixed(0)}% of linked-scroll samples were within one source line`);
  check(worst <= 4, `${label}: worst linked-scroll gap is ${worst} lines`);

  // No feedback: after one wheel the panes settle and stay still.
  await page.mouse.move(360, 450);
  await page.mouse.wheel(0, -99999);
  await page.waitForTimeout(250);
  await page.mouse.wheel(0, 1500);
  await page.waitForTimeout(400);
  const before = await positions(page);
  await page.waitForTimeout(500);
  const after = await positions(page);
  check(Math.abs(before.renderedTop - after.renderedTop) <= 1 && Math.abs(before.sourceTop - after.sourceTop) <= 1,
    `${label}: the panes keep drifting after a scroll (${before.renderedTop}->${after.renderedTop}, ${before.sourceTop}->${after.sourceTop})`);

  // The Link scrolling toggle.
  const toggle = page.locator('#split-link-toggle');
  check((await toggle.count()) === 1, `${label}: Split shows a Link scrolling toggle`);
  check((await toggle.getAttribute('aria-pressed')) === 'true', `${label}: Link scrolling defaults to on`);
  await toggle.click();
  check((await toggle.getAttribute('aria-pressed')) === 'false', `${label}: the toggle turns off`);
  const stored = await page.evaluate(() => window.__splitGate.settings.get('splitLinkScroll'));
  check(stored === false, `${label}: the preference is persisted through the settings boundary (got ${JSON.stringify(stored)})`);
  const rawBefore = (await positions(page)).sourceTop;
  await page.mouse.move(360, 450);
  await page.mouse.wheel(0, 1800);
  await page.waitForTimeout(350);
  const independent = await positions(page);
  check(Math.abs(independent.sourceTop - rawBefore) <= 2, `${label}: with Link scrolling off the Raw pane stays put (${rawBefore} -> ${independent.sourceTop})`);
  await page.mouse.move(1080, 450);
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(350);
  const rawMoved = await positions(page);
  check(Math.abs(rawMoved.renderedTop - independent.renderedTop) <= 2, `${label}: with Link scrolling off the rendered pane stays put when Raw scrolls`);
  await toggle.click();
  await page.waitForTimeout(500);
  const rejoined = await positions(page);
  check(lineGap(rejoined) <= 2, `${label}: turning Link scrolling back on re-aligns the panes (${lineGap(rejoined)} lines apart)`);
}

try {
  for (const { id, strict } of THEMES) {
    const label = id;
    const { context, page, problems } = await openSplit('split-sample', id);
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    check(theme === id, `${label}: the ${id} theme is applied (got ${theme})`);

    if (id === 'paper') {
      const layout = await page.evaluate(() => {
        const box = (selector) => { const rect = document.querySelector(selector).getBoundingClientRect(); return { left: rect.left, width: rect.width, height: rect.height }; };
        const mono = parseFloat(getComputedStyle(document.querySelector('.cm-content')).fontSize);
        return { rendered: box('.rendered-pane'), source: box('.source-pane'), gutter: Boolean(document.querySelector('.cm-lineNumbers .cm-gutterElement')), wrapping: document.querySelector('.cm-content').classList.contains('cm-lineWrapping'), divider: getComputedStyle(document.querySelector('.rendered-pane')).borderInlineEndWidth, mono };
      });
      check(Math.abs(layout.rendered.width - layout.source.width) <= 2, `layout: equal panes (${layout.rendered.width} vs ${layout.source.width})`);
      check(layout.gutter, 'layout: line numbers are on in the Raw pane');
      check(layout.wrapping, 'layout: long lines wrap in the Raw pane');
      check(parseFloat(layout.divider) >= 1, 'layout: a divider separates the panes');
      check(layout.mono > 8, `layout: Raw text has a readable size (${layout.mono}px)`);
    }

    await selectionChecks(page, label);

    // Theme colours, with a mirror showing in both panes.
    const rawBox = await textBox(page, '.cm-content', 'quick brown fox');
    await drag(page, rawBox);
    await page.waitForTimeout(150);
    const renderedPaint = await renderedHighlightText(page);
    check(renderedPaint === 'quick brown fox', `${label}: rendered mirror is present for the colour check`);
    await clearSelection(page);
    const box = await textBox(page, '.rendered-pane .markdown-view', 'jumps over the lazy dog');
    await drag(page, box);
    await waitFor(page, mirrorText, (text) => text.length > 0, 300);
    const colours = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const probe = document.createElement('span');
      document.body.append(probe);
      const resolve = (name, property) => { probe.style[property] = `var(${name})`; return getComputedStyle(probe)[property]; };
      const mark = document.querySelector('.cm-content .cm-mirror-selection');
      const styles = mark ? getComputedStyle(mark) : null;
      const result = {
        mirrorBg: root.getPropertyValue('--mirror-selection-bg').trim(),
        mirrorText: root.getPropertyValue('--mirror-selection-text').trim(),
        selectionBg: root.getPropertyValue('--selection-bg').trim(),
        mirrorBgRgb: resolve('--mirror-selection-bg', 'backgroundColor'),
        mirrorTextRgb: resolve('--mirror-selection-text', 'color'),
        cmMark: styles ? { background: styles.backgroundColor, color: styles.color, decoration: styles.textDecorationLine } : null,
      };
      probe.remove();
      return result;
    });
    themeChecks(label, strict, colours);
    if (cli.screenshots) mkdirSync(cli.screenshots, { recursive: true });
    if (cli.screenshots) await page.screenshot({ path: join(cli.screenshots, `split-${id}-rendered-select.png`) });
    // And the other way round, for the same review.
    if (cli.screenshots) {
      await clearSelection(page);
      const back = await textBox(page, '.cm-content', 'quick brown fox');
      if (back) {
        await drag(page, back);
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(cli.screenshots, `split-${id}-raw-select.png`) });
      }
    }
    await clearSelection(page);

    if (id === 'paper') {
      await linkChecks(page, label);
      // A resize keeps the panes together and the mirror in place.
      const gate = await openSplit('split-sample', id, { width: 1440, height: 900 });
      await gate.page.mouse.move(360, 450);
      await gate.page.mouse.wheel(0, 3000);
      await gate.page.waitForTimeout(300);
      await gate.page.setViewportSize({ width: 1100, height: 760 });
      await gate.page.waitForTimeout(600);
      check(lineGap(await positions(gate.page)) <= 2, 'resize: the panes are still aligned after the window shrinks');
      await gate.page.mouse.move(300, 400);
      await gate.page.mouse.wheel(0, 1200);
      await gate.page.waitForTimeout(350);
      check(lineGap(await positions(gate.page)) <= 2, 'resize: linked scrolling still follows after a resize');
      problems.push(...gate.problems);
      await gate.context.close();
    }
    check(problems.length === 0, `${label}: page errors: ${problems.slice(0, 3).join(' | ')}`);
    await context.close();
  }

  // CRLF sources: offsets must survive the line-ending conversion in both directions.
  const crlf = await openSplit('split-crlf', 'paper');
  await selectionChecks(crlf.page, 'crlf', { crlf: true });
  await crlf.page.mouse.move(360, 450);
  await crlf.page.mouse.wheel(0, 2400);
  await crlf.page.waitForTimeout(400);
  const crlfGap = lineGap(await positions(crlf.page));
  check(crlfGap <= 2, `crlf: linked scrolling stays aligned on a CRLF document (${crlfGap} lines apart)`);
  check(crlf.problems.length === 0, `crlf: page errors: ${crlf.problems.slice(0, 3).join(' | ')}`);
  await crlf.context.close();
} finally {
  await browser.close();
  await server.close();
  tidy();
}

for (const note of notes) console.log(`  ${note}`);
if (failures.length) {
  console.error('\nSplit view gate failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('Split view gate passed.');
