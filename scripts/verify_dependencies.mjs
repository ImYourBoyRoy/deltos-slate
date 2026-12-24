#!/usr/bin/env node

import { spawnTool } from './lib/process.mjs';

// Mirrors the verification gates from AGENTS.md that run headlessly on a
// hosted runner. `smoke:visual` and `smoke:selection` are curated subsets of
// the full Vitest run, so `pnpm test` already covers them. Packaged-binary,
// installer, and signing gates need a built app and run in the native-smoke
// and release jobs instead.
/** @type {Array<[string, string[]]>} */
const commands = [
  ['pnpm', ['check:toolchains']],
  ['pnpm', ['lint:scripts']],
  ['pnpm', ['test:scripts']],
  ['pnpm', ['architecture:check']],
  ['pnpm', ['themes:check']],
  ['pnpm', ['themes:contrast']],
  ['pnpm', ['exec', 'playwright', 'install', 'chromium']],
  ['pnpm', ['peers', 'check']],
  ['pnpm', ['check']],
  ['pnpm', ['check:scripts']],
  ['pnpm', ['lint']],
  ['pnpm', ['test']],
  ['pnpm', ['build']],
  ['pnpm', ['smoke:renderers']],
  ['pnpm', ['smoke:media-privacy']],
  ['pnpm', ['smoke:lifecycle']],
  ['pnpm', ['smoke:block-drag']],
  ['pnpm', ['smoke:split']],
  ['pnpm', ['accessibility:audit']],
  ['pnpm', ['wcagate:verify']],
  ['pnpm', ['audit:updater']],
  ['pnpm', ['audit', '--audit-level', 'high']],
  ['cargo', ['fmt', '--manifest-path', 'src-tauri/Cargo.toml', '--check']],
  ['cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--all-targets', '--all-features']],
  ['cargo', ['clippy', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--all-targets', '--all-features', '--', '-D', 'warnings']],
  ['cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--all-features']],
  ['cargo', ['audit']],
  ['cargo', ['deny', 'check']],
];

for (const [command, args] of commands) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const cargoAuditCommand = command === 'cargo' && (args[0] === 'audit' || args[0] === 'deny');
  const result = spawnTool(command, args, { stdio: 'inherit', cwd: cargoAuditCommand ? 'src-tauri' : '.' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
