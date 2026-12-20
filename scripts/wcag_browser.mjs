#!/usr/bin/env node
/** Start the audited UI, then run WCAGate doctor and its fail-closed gate. */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { projectRoot as root, startViteServer } from './lib/browser.mjs';

const cli = resolve(root, 'node_modules/@imyourboyroy/wcagate/bin/wcagate.mjs');
function run(args) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit', windowsHide: true });
    child.on('error', reject); child.on('exit', (code) => resolveRun(code ?? 1));
  });
}
let server;
try {
  if (await run(['doctor']) !== 0) process.exitCode = 1;
  else {
    // An OS-assigned free port avoids colliding with `pnpm dev` (port 1420,
    // strictPort). wcagate.config.mjs names localhost:1420, so override it.
    const started = await startViteServer({ host: 'localhost' });
    server = started.server;
    process.exitCode = await run(['run', '--base-url', started.origin]);
  }
} finally { await server?.close(); }
