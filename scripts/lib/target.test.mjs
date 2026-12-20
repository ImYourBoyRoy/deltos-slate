import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findTargetTriple, resolveTarget } from './target.mjs';

/** @type {{ hostPlatform: NodeJS.Platform, hostArch: NodeJS.Architecture }} */
const host = { hostPlatform: 'linux', hostArch: 'x64' };

test('--target is read in both spellings and ignores other Tauri arguments', () => {
  assert.equal(findTargetTriple([]), undefined);
  assert.equal(findTargetTriple(['--target', 'aarch64-apple-darwin', '--config', 'x.json']), 'aarch64-apple-darwin');
  assert.equal(findTargetTriple(['--config', 'x.json', '--target=x86_64-pc-windows-msvc']), 'x86_64-pc-windows-msvc');
});

test('the host is the target without --target', () => {
  assert.deepEqual(resolveTarget([], { ...host, hostPlatform: 'win32', hostArch: 'arm64' }), {
    targetTriple: undefined,
    targetPlatform: 'win32',
    targetArchitecture: 'arm64',
    binaryName: 'markdown-desktop.exe',
    platformDirectory: 'win32-arm64',
  });
});

test('every release-matrix triple maps to its staging directory', () => {
  const expected = {
    'aarch64-pc-windows-msvc': 'win32-arm64',
    'aarch64-apple-darwin': 'darwin-arm64',
    'x86_64-apple-darwin': 'darwin-x64',
    'aarch64-unknown-linux-gnu': 'linux-arm64',
    'x86_64-unknown-linux-gnu': 'linux-x64',
    'x86_64-pc-windows-msvc': 'win32-x64',
    'i686-pc-windows-msvc': 'win32-ia32',
  };
  for (const [triple, directory] of Object.entries(expected)) {
    assert.equal(resolveTarget(['--target', triple], host).platformDirectory, directory, triple);
  }
  assert.equal(resolveTarget(['--target', 'aarch64-pc-windows-msvc'], host).binaryName, 'markdown-desktop.exe');
  assert.equal(resolveTarget(['--target', 'aarch64-apple-darwin'], host).binaryName, 'markdown-desktop');
});

test('unsupported platforms fail with the caller label', () => {
  assert.throws(() => resolveTarget(['--target', 'wasm32-unknown-unknown'], { ...host, label: 'Tauri smoke' }), /Unsupported Tauri smoke target: wasm32-unknown-unknown/);
  assert.throws(() => resolveTarget([], { hostPlatform: 'freebsd', hostArch: 'x64' }), /Unsupported Tauri target: freebsd/);
});
