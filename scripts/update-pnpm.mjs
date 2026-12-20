#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MIN_PNPM, versionAtLeast } from './upgrade-plan.mjs';
import { runTool } from './lib/process.mjs';

// npm/pnpm are Windows .cmd shims; scripts/lib/process.mjs handles that safely.
const run = (command, args) => runTool(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });

function resolvedPnpm() {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  const output = run(locator, ['pnpm']);
  const first = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (!first) throw new Error('Could not resolve the active pnpm executable');
  return first;
}

function isNpmGlobalShim(executable) {
  const globalRoot = run('npm', ['root', '--global']);
  const packageManifest = join(globalRoot, 'pnpm', 'package.json');
  if (!existsSync(packageManifest)) return false;
  const executableDirectory = dirname(executable);
  const globalBinDirectories = new Set([
    dirname(globalRoot),
    join(dirname(dirname(globalRoot)), 'bin'),
  ]);
  if (!globalBinDirectories.has(executableDirectory)) return false;
  try {
    const manifest = JSON.parse(readFileSync(packageManifest, 'utf8'));
    return manifest.name === 'pnpm';
  } catch {
    return false;
  }
}

const before = run('pnpm', ['--version']);
const executable = resolvedPnpm();

if (isNpmGlobalShim(executable)) {
  // npm owns this shim, so pnpm self-update would leave the command resolved by
  // the shell unchanged. Update the owner directly and verify it afterward.
  console.log(`Updating npm-managed pnpm at ${executable}`);
  run('npm', ['install', '--global', 'pnpm@latest']);
} else {
  console.log(`Updating pnpm through its self-update channel (${executable})`);
  run('pnpm', ['self-update', '--latest']);
}

const after = run('pnpm', ['--version']);
if (!/^\d+\.\d+\.\d+$/.test(after) || !versionAtLeast(after, MIN_PNPM)) {
  throw new Error(`pnpm update did not produce a stable ${MIN_PNPM}+ command; before=${before}, after=${after}`);
}

console.log(`pnpm ${before} -> ${after} (${resolvedPnpm()})`);
