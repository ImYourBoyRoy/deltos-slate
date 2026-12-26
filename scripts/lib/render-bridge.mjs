// ./scripts/lib/render-bridge.mjs
/** The app's real Rust renderer for browser gates: real HTML, real source maps, no app window. */
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { projectRoot } from './browser.mjs';

export function startRenderBridge() {
  const manifest = join(projectRoot, 'src-tauri', 'Cargo.toml');
  execFileSync('cargo', ['build', '--quiet', '--manifest-path', manifest, '--example', 'render_bridge'], { stdio: 'inherit' });
  const name = process.platform === 'win32' ? 'render_bridge.exe' : 'render_bridge';
  const child = spawn(join(process.env.CARGO_TARGET_DIR ?? join(projectRoot, 'src-tauri', 'target'), 'debug', 'examples', name), { stdio: ['pipe', 'pipe', 'inherit'] });
  /** @type {((line: string) => void)[]} */
  const waiting = [];
  createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.(line));
  return {
    /** @param {string} source @param {string} profile @returns {Promise<string>} */
    render: (source, profile) => new Promise((resolve) => {
      waiting.push(resolve);
      child.stdin.write(`${JSON.stringify([source, profile || 'github'])}\n`);
    }),
    close: () => { child.stdin.end(); child.kill(); },
  };
}
