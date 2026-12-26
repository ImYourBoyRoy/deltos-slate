// ./scripts/lib/browser.mjs
/**
 * Vite dev server + headless Chromium harness shared by the browser gates.
 *
 * The server binds an OS-assigned free port on 127.0.0.1 (or `host`) so these
 * gates never collide with `pnpm dev` (which owns port 1420 with strictPort).
 * `vite` and `playwright` load lazily so importing this module stays cheap.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Start the project's Vite dev server on a free port. Caller must `close()`. */
export async function startViteServer({ root = projectRoot, host = '127.0.0.1' } = {}) {
  const { createServer } = await import('vite');
  const server = await createServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    logLevel: 'error',
    // A gate must finish on the page it opened, even when a file is edited meanwhile.
    server: { host, port: 0, strictPort: false, open: false, hmr: false, watch: null },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Vite did not expose a local test server');
  }
  return { server, port: address.port, origin: `http://${host}:${address.port}` };
}

/**
 * Run `run({ server, browser, origin, port })` against a fresh dev server and
 * headless Chromium, always closing both afterwards.
 */
export async function withViteChromium(run, options = {}) {
  const { chromium } = await import('playwright');
  const { server, port, origin } = await startViteServer(options);
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    return await run({ server, browser, origin, port });
  } finally {
    await browser?.close();
    await server.close();
  }
}
