#!/usr/bin/env node
/**
 * Long-task and time-to-first-block measurement for opening large documents.
 *
 * Opens the real application shell (scripts/fixtures/large-doc.html, simulated
 * IPC) on a pre-rendered MDRF frame under Chromium CPU throttling and reports,
 * per document: time to the first rendered block, time until the rendered pane
 * stops being busy, the longest main-thread task and the number of tasks over
 * 50 ms. Frames come from the Rust `frame_benchmark` test:
 *
 *   FRAME_BENCH_DIR=<dir> FRAME_BENCH_ONLY=doc-128k,doc-1m,doc-5m \
 *     cargo test --manifest-path src-tauri/Cargo.toml --lib frame_benchmark -- --ignored
 *   node scripts/measure_mount_tasks.mjs <dir> [--throttle 4] [--docs doc-128k,doc-1m]
 *
 * Exits non-zero when `--max-task-ms N` is given and a document exceeds it.
 * `--budget` asserts generous per-document limits (scaled by throttle / 4) on
 * first block, completion and longest task, so a regression of an order of
 * magnitude fails; `--parity` compares the laid-out height of the chunk-wrapped
 * document with the same blocks unwrapped (content-visibility forced visible):
 * the difference must stay within 1 px per 1000 blocks.
 * Manual measurement tool, not part of `pnpm check`.
 */
import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startViteServer } from './lib/browser.mjs';

const { values: cli, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    throttle: { type: 'string', default: '4' },
    docs: { type: 'string', default: 'doc-128k,doc-1m' },
    'max-task-ms': { type: 'string' },
    'timeout-s': { type: 'string', default: '300' },
    edit: { type: 'boolean', default: false },
    profile: { type: 'boolean', default: false },
    trace: { type: 'boolean', default: false },
    css: { type: 'string' },
    scroll: { type: 'boolean', default: false },
    budget: { type: 'boolean', default: false },
    parity: { type: 'boolean', default: false },
  },
});
const dir = resolve(positionals[0] ?? process.env.FRAME_BENCH_DIR ?? '');
if (!existsSync(dir)) {
  console.error('Pass the directory written by the frame_benchmark Rust test.');
  process.exit(2);
}
const throttle = Number(cli.throttle);
const timeoutMs = Number(cli['timeout-s']) * 1000;
const maxTaskMs = cli['max-task-ms'] === undefined ? undefined : Number(cli['max-task-ms']);

const { chromium } = await import('playwright');
const { server, origin } = await startViteServer();
server.middlewares.use('/__bench', (request, response) => {
  const name = decodeURIComponent((request.url ?? '/').slice(1));
  const file = resolve(dir, name);
  if (!file.startsWith(dir) || !existsSync(file)) { response.statusCode = 404; response.end(); return; }
  createReadStream(file).pipe(response);
});
// Connect middleware runs in registration order; move ours ahead of Vite's SPA fallback.
server.middlewares.stack.unshift(server.middlewares.stack.pop());

/** Sum main-thread rendering work by trace event name (style, layout, paint ...). */
function printTrace(name, trace) {
  const events = Array.isArray(trace) ? trace : trace.traceEvents;
  const totals = new Map();
  for (const event of events) {
    if (event.ph !== 'X' || !event.dur) continue;
    const entry = totals.get(event.name) ?? { ms: 0, count: 0, max: 0 };
    entry.ms += event.dur / 1000;
    entry.count += 1;
    entry.max = Math.max(entry.max, event.dur / 1000);
    totals.set(event.name, entry);
  }
  const wanted = ['RunTask', 'UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'Commit', 'HitTest', 'IntersectionObserverController::computeIntersections', 'FunctionCall', 'EvaluateScript', 'ParseHTML', 'V8.GC_MC_BACKGROUND_MARKING'];
  // The longest tasks and the biggest events inside each (same thread, time-contained).
  const complete = events.filter((event) => event.ph === 'X' && event.dur);
  const tasks = complete.filter((event) => event.name === 'RunTask').sort((a, b) => b.dur - a.dur).slice(0, 4);
  for (const task of tasks) {
    const inside = complete.filter((event) => event.tid === task.tid && event.pid === task.pid && event !== task && event.ts >= task.ts && event.ts + event.dur <= task.ts + task.dur && event.name !== 'RunTask');
    const calls = inside.filter((event) => event.name === 'FunctionCall').sort((a, b) => b.dur - a.dur).slice(0, 4).map((event) => `${event.args?.data?.functionName || '(anon)'} ${String(event.args?.data?.url ?? '').split('/').pop()?.split('?')[0]}:${event.args?.data?.lineNumber} ${Math.round(event.dur / 1000)}ms`);
    const bigs = [...calls, ...inside.filter((event) => event.name !== 'FunctionCall').sort((a, b) => b.dur - a.dur).slice(0, 6).map((event) => `${event.name}${event.args?.data?.functionName ? '(' + event.args.data.functionName + ')' : ''} ${Math.round(event.dur / 1000)}ms`)];
    console.log(`  task ${Math.round(task.dur / 1000)} ms: ${bigs.join('; ')}`);
  }
  const buckets = [[0, 1], [1, 5], [5, 10], [10, 50], [50, 1e9]].map(([low, high]) => {
    const inBucket = complete.filter((event) => event.name === 'RunTask' && event.dur / 1000 >= low && event.dur / 1000 < high);
    return `${low}-${high >= 1e9 ? '∞' : high}ms: ${inBucket.length} tasks, ${Math.round(inBucket.reduce((sum, event) => sum + event.dur / 1000, 0))} ms`;
  });
  console.log(`  RunTask histogram: ${buckets.join(' | ')}`);
  console.log(`\nTrace ${name}: event totals (all threads; ms)`);
  for (const key of wanted) {
    const entry = totals.get(key);
    if (entry) console.log(`  ${key}: ${Math.round(entry.ms)} ms in ${entry.count} (max ${Math.round(entry.max)} ms)`);
  }
}

/**
 * Attribute the longest main-thread tasks to functions: samples of a V8 CPU
 * profile that fall inside each long task's window, ranked by self time, plus
 * the inclusive time of the most expensive named frames.
 */
function printProfile(name, profile, clockOffsetMs, longTasks) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const label = (node) => `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url.split('/').slice(-1)[0].split('?')[0]}:${node.callFrame.lineNumber + 1}`;
  const samples = [];
  let clock = profile.startTime / 1000 + clockOffsetMs;
  for (const [index, id] of profile.samples.entries()) {
    clock += (profile.timeDeltas[index] ?? 0) / 1000;
    samples.push({ at: clock, id });
  }
  const top = (map, count) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, count).map(([key, ms]) => `${key} ${Math.round(ms)}ms`);
  console.log(`\nProfile ${name}: attribution of the longest tasks`);
  for (const [start, duration] of [...longTasks].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    const self = new Map();
    const incl = new Map();
    let previous = start;
    for (const sample of samples) {
      if (sample.at < start || sample.at > start + duration) continue;
      const delta = Math.min(2, sample.at - previous) || 0.5;
      previous = sample.at;
      const node = byId.get(sample.id);
      self.set(label(node), (self.get(label(node)) ?? 0) + delta);
      const seen = new Set();
      for (let at = sample.id; at !== undefined; at = parent.get(at)) {
        const key = label(byId.get(at));
        if (!seen.has(key)) { seen.add(key); incl.set(key, (incl.get(key) ?? 0) + delta); }
      }
    }
    console.log(`  ${Math.round(duration)} ms task at ${Math.round(start)} ms`);
    console.log(`    self: ${top(self, 3).join('; ')}`);
    console.log(`    incl: ${top(incl, 30).filter((line) => !/^[(]|runtime-|cooperative|runStepsSliced|task-scheduler/.test(line)).slice(0, 9).join('; ')}`);
  }
}

/** Generous ceilings at 4x CPU throttle, in milliseconds; scaled linearly with the throttle rate. */
const BUDGETS = {
  'doc-128k': { firstBlockMs: 4_000, doneMs: 25_000, longestTaskMs: 2_500 },
  'doc-1m': { firstBlockMs: 10_000, doneMs: 90_000, longestTaskMs: 8_000 },
  'doc-5m': { firstBlockMs: 40_000, doneMs: 450_000, longestTaskMs: 30_000 },
};

const browser = await chromium.launch({ headless: true });
let failed = false;
try {
  const rows = [];
  for (const name of String(cli.docs).split(',').filter(Boolean)) {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await page.addInitScript(() => {
      const state = { start: performance.now(), firstBlock: null, longTasks: [], done: null };
      /** @type {any} */ (window).__mountProbe = state;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.longTasks.push([entry.startTime, entry.duration]);
      }).observe({ type: 'longtask', buffered: true });
      const watch = () => {
        const view = document.querySelector('.markdown-view');
        if (!view) return false;
        if (state.firstBlock === null && view.firstElementChild) state.firstBlock = performance.now();
        return true;
      };
      new MutationObserver(watch).observe(document, { childList: true, subtree: true });
    });
    if (cli.profile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
    if (cli.trace) await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink'] });
    if (cli.css) await page.addInitScript((css) => { document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); }); }, cli.css);
    const started = Date.now();
    await page.goto(`${origin}/scripts/fixtures/large-doc.html?frame=${encodeURIComponent(name)}`);
    if (cli.edit) {
      const button = page.locator('button.toolbar-edit:not(.is-editing):visible').first();
      await button.waitFor({ timeout: timeoutMs }).then(() => button.click()).catch(() => undefined);
    }
    // While the rest of the document is still mounting, the first screenful must scroll.
    let scrollWhilePartial = null;
    if (cli.scroll) {
      await page.waitForFunction(() => document.querySelector('.markdown-view')?.firstElementChild, undefined, { timeout: timeoutMs, polling: 100 });
      const probe = () => page.evaluate(() => {
        const view = document.querySelector('.markdown-view');
        let scroller = view?.parentElement ?? null;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        return { state: /** @type {HTMLElement | null} */ (view)?.dataset.mountState ?? 'complete', top: scroller?.scrollTop ?? -1, blocks: /** @type {HTMLElement | null} */ (view)?.dataset.mountedBlocks ?? null, status: Boolean(document.querySelector('.rendered-mount-status')), inert: view?.hasAttribute('inert') ?? null, scroller: scroller ? `${scroller.tagName}.${String(scroller.className).split(' ')[0]}` : null, range: scroller ? scroller.scrollHeight - scroller.clientHeight : null };
      });
      const before = await probe();
      if (process.env.NO_INERT) await page.evaluate(() => document.querySelector('.markdown-view')?.removeAttribute('inert'));
      await page.mouse.move(300, 450);
      await page.mouse.wheel(0, 700);
      await page.waitForTimeout(2500);
      await page.waitForTimeout(500);
      const after = await probe();
      scrollWhilePartial = { statusIndicator: after.status, inert: after.inert, scroller: after.scroller, scrollRange: after.range, stateBefore: before.state, scrolledPx: after.top - before.top, blocksBefore: before.blocks, stateAfter: after.state };
    }
    // Done: the pane has content, is not aria-busy, and the main thread has been quiet for a while.
    await page.waitForFunction((editing) => {
      const view = document.querySelector('.markdown-view');
      const perf = window.__MARKDOWN_DESKTOP_PERF__?.snapshot();
      const finished = perf?.measures.some((measure) => measure.name === (editing ? 'rendered-pane.block-editing' : 'rendered-pane.enhance'));
      if (!view || !view.firstElementChild || !finished) return false;
      const state = /** @type {any} */ (window).__mountProbe;
      if (state.done === null) state.done = performance.now();
      return true;
    }, Boolean(cli.edit), { timeout: timeoutMs, polling: 250 }).catch(async (error) => {
      const state = await page.evaluate(() => ({
        measures: (window.__MARKDOWN_DESKTOP_PERF__?.snapshot().measures ?? []).map((measure) => `${measure.name}:${Math.round(measure.durationMs)}`).slice(-12),
        mountState: /** @type {HTMLElement | null} */ (document.querySelector('.markdown-view'))?.dataset.mountState,
        editing: Boolean(document.querySelector('button.toolbar-edit.is-editing')),
      })).catch(() => null);
      console.error('Timed out waiting for the document to finish:', JSON.stringify(state));
      throw error;
    });
    await page.waitForTimeout(500 * Math.max(1, throttle / 2));
    if (cli.trace) printTrace(name, JSON.parse((await browser.stopTracing()).toString()));
    const pageNow = cli.profile ? await page.evaluate(() => performance.now()) : 0;
    const profiled = cli.profile ? (await cdp.send('Profiler.stop')).profile : null;
    const clockOffsetMs = profiled ? pageNow - profiled.endTime / 1000 : 0;
    const result = await page.evaluate(() => {
      const state = /** @type {any} */ (window).__mountProbe;
      const perf = window.__MARKDOWN_DESKTOP_PERF__?.snapshot();
      const phases = {};
      for (const measure of perf?.measures ?? []) phases[measure.name] = Math.round((phases[measure.name] ?? 0) + measure.durationMs);
      const view = document.querySelector('.markdown-view');
      const slow = (perf?.measures ?? []).filter((measure) => measure.name === 'large-mount.slice').map((measure) => [Math.round(measure.durationMs), measure.detail?.blocks]).filter(([ms]) => Number(ms) >= 20);
      return {
        slowSlices: slow.slice(0, 12),
        openAt: /** @type {any} */ (window).__openAt ?? 0,
        firstBlockAt: state.firstBlock,
        firstBlockMs: state.firstBlock - (/** @type {any} */ (window).__openAt ?? state.start),
        doneMs: state.done - (/** @type {any} */ (window).__openAt ?? state.start),
        longTasks: state.longTasks.map(([at, duration]) => [Math.round(at), Math.round(duration)]),
        blocks: view?.children.length ?? 0,
        mapped: view?.querySelectorAll('[data-map-id]').length ?? 0,
        phases,
        census: (() => {
          const rows = [];
          for (const element of document.querySelectorAll('body *')) {
            const count = element.getElementsByTagName('*').length;
            if (count > 1500 && ![...element.children].some((child) => child.getElementsByTagName('*').length > count * 0.9)) rows.push(`${element.tagName.toLowerCase()}.${String(element.className).split(' ')[0]}:${count}`);
          }
          return rows.slice(0, 6);
        })(),
      };
    });
    let parity = null;
    if (cli.parity) {
      parity = await page.evaluate(() => {
        const view = document.querySelector('.markdown-view');
        if (!view) return null;
        const style = document.createElement('style');
        // Never skip rendering, but keep the layout containment content-visibility implies on the wrappers.
        style.textContent = '.markdown-view > [data-mount-chunk] { content-visibility: visible !important; contain: layout style paint !important; }';
        document.head.append(style);
        const height = () => view.getBoundingClientRect().height;
        const wrappers = [...view.querySelectorAll(':scope > [data-mount-chunk]')];
        const blocks = wrappers.reduce((sum, wrapper) => sum + wrapper.childElementCount, 0) + [...view.children].filter((child) => !child.hasAttribute('data-mount-chunk')).length;
        const chunked = height();
        const margins = wrappers.map((wrapper) => /** @type {HTMLElement} */ (wrapper).style.marginBlockStart);
        for (const wrapper of wrappers) /** @type {HTMLElement} */ (wrapper).style.marginBlockStart = '';
        const uncompensated = height();
        wrappers.forEach((wrapper, index) => { /** @type {HTMLElement} */ (wrapper).style.marginBlockStart = margins[index] ?? ''; });
        // Reference: the ordinary layout of a small document, with no containment at all.
        for (const wrapper of wrappers) wrapper.replaceWith(...wrapper.childNodes);
        style.textContent = '.markdown-view > * { content-visibility: visible !important; contain: none !important; }';
        const flat = height();
        return { wrappers: wrappers.length, blocks, chunked, uncompensated, flat };
      });
    }
    if (profiled) printProfile(name, profiled, clockOffsetMs, [...result.longTasks, [result.openAt, result.firstBlockAt - result.openAt]]);
    const durations = result.longTasks.map(([, duration]) => duration);
    const longest = Math.max(0, ...durations);
    rows.push({ name, ...result, longest, over50: durations.length, wallMs: Date.now() - started });
    console.log(JSON.stringify({ name, throttle, firstBlockMs: Math.round(result.firstBlockMs), doneMs: Math.round(result.doneMs), longestTaskMs: longest, tasksOver50ms: durations.length, topTasks: [...durations].sort((left, right) => right - left).slice(0, 8), blocks: result.blocks, mapped: result.mapped, phases: result.phases, census: result.census, slowSlices: result.slowSlices, scrollWhilePartial }));
    if (maxTaskMs !== undefined && longest > maxTaskMs) failed = true;
    if (parity) {
      const allowed = Math.max(1, parity.blocks / 1000);
      const drift = parity.chunked - parity.flat;
      console.log(JSON.stringify({ name, parity: { ...parity, driftPx: Number(drift.toFixed(2)), uncompensatedDriftPx: Number((parity.uncompensated - parity.flat).toFixed(2)), allowedPx: allowed } }));
      if (Math.abs(drift) > allowed) { failed = true; console.error(`${name}: chunked layout differs from flat by ${drift.toFixed(2)} px (allowed ${allowed.toFixed(2)}).`); }
    }
    if (cli.budget) {
      const limit = BUDGETS[name];
      const scale = Math.max(1, throttle) / 4;
      if (!limit) console.error(`No budget defined for ${name}.`);
      else {
        const measured = { firstBlockMs: result.firstBlockMs, doneMs: result.doneMs, longestTaskMs: longest };
        for (const [key, value] of Object.entries(measured)) {
          if (value > limit[key] * scale) { failed = true; console.error(`${name}: ${key} ${Math.round(value)} ms exceeds the ${Math.round(limit[key] * scale)} ms budget.`); }
        }
      }
    }
    await context.close();
  }
  console.log(`\nCPU throttle ${throttle}x${cli.edit ? ' (visual editing)' : ''}`);
  console.log('| document | first block | done | longest task | tasks > 50 ms |');
  console.log('|---|---|---|---|---|');
  for (const row of rows) console.log(`| ${row.name} | ${Math.round(row.firstBlockMs)} ms | ${Math.round(row.doneMs)} ms | ${row.longest} ms | ${row.over50} |`);
} finally {
  await browser.close();
  await server.close();
}
if (failed) {
  console.error(maxTaskMs === undefined ? 'A measurement exceeded its budget or parity limit.' : `A document exceeded the ${maxTaskMs} ms task budget (or another limit).`);
  process.exit(1);
}
