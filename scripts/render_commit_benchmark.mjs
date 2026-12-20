#!/usr/bin/env node
// ./scripts/render_commit_benchmark.mjs
/**
 * Measure full innerHTML vs incremental block commit on a large synthetic document.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnTool } from './lib/process.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const result = spawnTool(
  'pnpm',
  ['exec', 'vitest', 'run', 'src/lib/markdown-view-dom-commit.benchmark.test.ts'],
  {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, MARKDOWN_DESKTOP_BENCHMARK: '1' },
  },
);
if (result.error) throw result.error;

process.exit(result.status ?? 1);
