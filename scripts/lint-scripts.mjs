#!/usr/bin/env node
// ./scripts/lint-scripts.mjs
/**
 * Syntax-check every project script with `node --check` (no new dependency).
 * Usage: node scripts/lint-scripts.mjs   (pnpm lint:scripts)
 */
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnTool } from './lib/process.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const scriptsRoot = join(projectRoot, 'scripts');

function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collect(path);
    return entry.isFile() && /\.(?:mjs|cjs|js)$/.test(entry.name) ? [path] : [];
  });
}

const files = collect(scriptsRoot).sort();
const failures = [];
for (const file of files) {
  // `encoding: 'utf8'` makes stdout/stderr strings at runtime.
  const result = /** @type {import('node:child_process').SpawnSyncReturns<string>} */ (
    spawnTool(process.execPath, ['--check', file], { encoding: 'utf8', stdio: 'pipe' })
  );
  if (result.error || result.status !== 0) {
    failures.push(`${relative(projectRoot, file)}: ${result.error?.message ?? result.stderr.trim()}`);
  }
}

if (failures.length) {
  console.error(failures.join('\n\n'));
  process.exit(1);
}
console.log(`Script syntax check passed: ${files.length} files.`);
