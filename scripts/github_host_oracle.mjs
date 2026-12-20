#!/usr/bin/env node
// ./scripts/github_host_oracle.mjs
/**
 * Run the Rust GitHub-host fixture oracle against fixtures/github-readme.
 */
import { spawnTool } from './lib/process.mjs';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = join(projectRoot, 'src-tauri', 'Cargo.toml');
const oracle = join(projectRoot, 'fixtures', 'github-readme', 'oracle.json');
const generate = join(projectRoot, 'scripts', 'generate_github_fixtures.mjs');

if (!existsSync(oracle)) {
  console.error(`Missing oracle: ${oracle}`);
  process.exit(1);
}

// The fixture generator must succeed before the oracle runs against it.
const generated = spawnTool(process.execPath, [generate], { stdio: 'inherit' });
if (generated.error || generated.status !== 0) {
  console.error('Failed to generate GitHub README fixtures.');
  process.exit(generated.status ?? 1);
}

const result = spawnTool(
  'cargo',
  ['test', '--manifest-path', manifest, 'github_host_fixture_oracle', '--', '--nocapture'],
  { cwd: projectRoot, stdio: 'inherit' },
);
if (result.error) throw result.error;

process.exit(result.status ?? 1);
