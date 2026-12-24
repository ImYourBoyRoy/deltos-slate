#!/usr/bin/env node
/**
 * Browser-side measurements for the rendered-output IPC frame.
 *
 * Usage:
 *   FRAME_BENCH_DIR=<dir> cargo test --manifest-path src-tauri/Cargo.toml --lib \
 *     frame_benchmark -- --ignored --nocapture          # writes <name>.bin / <name>.json
 *   node scripts/measure_render_frame.mjs <dir>           # decodes them in Chromium
 *
 * For each generated document it times the current binary-frame decode against
 * `JSON.parse` of the JSON-era payload for the same data, the time to mount the
 * HTML and attach source-map ids (what a fresh open waits for before the first
 * block appears), and the retained JS heap. Not part of `pnpm check`; the
 * bounded regression guards live in src/lib/rendered-frame.test.ts and
 * src-tauri/src/render_frame.rs.
 */
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { startViteServer } from './lib/browser.mjs';

const dir = resolve(process.argv[2] ?? process.env.FRAME_BENCH_DIR ?? '');
if (!existsSync(dir)) {
  console.error('Pass the directory written by the frame_benchmark Rust test.');
  process.exit(2);
}
const names = readdirSync(dir).filter((file) => file.endsWith('.bin')).map((file) => file.slice(0, -4))
  .sort((left, right) => statSync(resolve(dir, `${left}.bin`)).size - statSync(resolve(dir, `${right}.bin`)).size);
const skipMount = new Set((process.env.SKIP_MOUNT ?? 'doc-20m').split(',').filter(Boolean));

const { chromium } = await import('playwright');
const { server, origin } = await startViteServer();
server.middlewares.use('/__bench', (request, response) => {
  const name = decodeURIComponent((request.url ?? '/').slice(1));
  if (name === 'blank.html') {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><meta charset="utf-8"><body><div id="host"></div>');
    return;
  }
  const file = resolve(dir, name);
  if (!file.startsWith(dir) || !existsSync(file)) { response.statusCode = 404; response.end(); return; }
  createReadStream(file).pipe(response);
});
// Connect middleware runs in registration order; move ours ahead of Vite's SPA fallback.
server.middlewares.stack.unshift(server.middlewares.stack.pop());
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-precise-memory-info', '--js-flags=--expose-gc --max-old-space-size=8192'],
});
try {
  const page = await browser.newPage();
  await page.goto(`${origin}/__bench/blank.html`);
  const rows = [];
  for (const name of names) {
    const row = await page.evaluate(async ({ name: documentName, mount }) => {
      // Built at run time so the script type-check does not resolve app modules.
      const lib = (/** @type {string} */ file) => import(/* @vite-ignore */ `/src/lib/${file}.ts`);
      const { decodeOpenedDocumentFrame } = await lib('rendered-frame');
      const { buildSourceSelectionIndex } = await lib('source-selection-index');
      const { attachSourceMapIds } = await lib('source-map');
      const { mountRenderedHtml } = await lib('large-document-mount');
      const settle = async () => { window.gc(); await new Promise((done) => setTimeout(done, 50)); window.gc(); };
      const heap = () => /** @type {any} */ (performance).memory.usedJSHeapSize;
      const host = document.getElementById('host');
      const out = { name: documentName };
      const measureMount = async (doc) => {
        const started = performance.now();
        await mountRenderedHtml(host, {
          html: doc.html, source: doc.source, sourceMap: doc.sourceMap,
          isCurrent: () => true, attachSourceMapIds,
          yieldToBrowser: () => Promise.resolve(),
        });
        const mounted = performance.now() - started;
        const indexStarted = performance.now();
        buildSourceSelectionIndex(doc.source, doc.sourceMap, doc.sourceMap.sourceHash);
        const indexed = performance.now() - indexStarted;
        host.replaceChildren();
        return { mounted, indexed };
      };

      // Binary frame.
      const frameBuffer = await (await fetch(`/__bench/${documentName}.bin`)).arrayBuffer();
      out.frameBytes = frameBuffer.byteLength;
      await settle();
      const heapBefore = heap();
      let started = performance.now();
      let doc = decodeOpenedDocumentFrame(frameBuffer);
      out.frameDecodeMs = performance.now() - started;
      await settle();
      out.frameHeapMiB = (heap() - heapBefore) / 1048576;
      if (!mount.includes(documentName)) {
        const timings = await measureMount(doc);
        out.frameMountMs = timings.mounted;
        out.frameIndexMs = timings.indexed;
        out.frameOpenToRenderedMs = out.frameDecodeMs + timings.mounted;
      }
      doc = undefined;

      // JSON-era payload for the same document.
      await settle();
      try {
        const jsonText = await (await fetch(`/__bench/${documentName}.json`)).text();
        out.jsonBytes = jsonText.length;
        await settle();
        const jsonHeapBefore = heap();
        started = performance.now();
        let parsed = JSON.parse(jsonText);
        out.jsonParseMs = performance.now() - started;
        await settle();
        out.jsonHeapMiB = (heap() - jsonHeapBefore) / 1048576;
        if (!mount.includes(documentName)) {
          const timings = await measureMount(parsed);
          out.jsonMountMs = timings.mounted;
          out.jsonIndexMs = timings.indexed;
          out.jsonOpenToRenderedMs = out.jsonParseMs + timings.mounted;
        }
        parsed = undefined;
      } catch (error) {
        out.jsonError = String(error);
      }
      return out;
    }, { name, mount: [...skipMount] });
    rows.push(row);
    console.log(JSON.stringify(row, (_key, value) => (typeof value === 'number' ? Math.round(value * 10) / 10 : value)));
  }
  const kib = (value) => (value === undefined ? 'n/a' : `${Math.round(value / 1024).toLocaleString()} KiB`);
  const ms = (value) => (value === undefined ? 'n/a' : `${Math.round(value)} ms`);
  console.log('\n| document | IPC bytes (frame / JSON) | decode (frame / JSON) | heap MiB (frame / JSON) | open→rendered (frame / JSON) |');
  console.log('|---|---|---|---|---|');
  for (const row of rows) {
    console.log(`| ${row.name} | ${kib(row.frameBytes)} / ${kib(row.jsonBytes)} | ${ms(row.frameDecodeMs)} / ${ms(row.jsonParseMs)} | ${Math.round(row.frameHeapMiB ?? 0)} / ${Math.round(row.jsonHeapMiB ?? 0)} | ${ms(row.frameOpenToRenderedMs)} / ${ms(row.jsonOpenToRenderedMs)} |`);
  }
} finally {
  await browser.close();
  await server.close();
}
