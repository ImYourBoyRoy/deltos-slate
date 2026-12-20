import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandSpec, runTool, spawnTool } from './process.mjs';

test('Windows pnpm/npm run through cmd.exe with validated tokens; other tools stay direct arrays', () => {
  assert.deepEqual(commandSpec('pnpm', ['tauri', 'build', '--target', 'aarch64-pc-windows-msvc'], 'win32'), ['cmd.exe', ['/d', '/s', '/c', 'pnpm tauri build --target aarch64-pc-windows-msvc']]);
  assert.deepEqual(commandSpec('pnpm', ['--config', 'C:\\ci\\tauri.conf.json'], 'win32')[1].at(-1), 'pnpm --config C:\\ci\\tauri.conf.json');
  for (const unsafe of ['x&whoami', 'x|y', 'x>file', 'a b', '%PATH%', 'x"y', 'x^y', '$(id)']) {
    assert.throws(() => commandSpec('pnpm', ['run', unsafe], 'win32'), /Unsafe Windows command token/, unsafe);
  }
  assert.deepEqual(commandSpec('cargo', ['--manifest-path', 'C:/A B/日本/Cargo.toml'], 'win32'), ['cargo', ['--manifest-path', 'C:/A B/日本/Cargo.toml']]);
  assert.deepEqual(commandSpec('pnpm', ['x&y'], 'linux'), ['pnpm', ['x&y']]);
});

test('spawnTool and runTool never use a shell and hide Windows consoles', () => {
  const output = runTool(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'with space & ampersand']);
  assert.equal(output, 'with space & ampersand');
  assert.equal(spawnTool(process.execPath, ['-e', 'process.exit(3)']).status, 3);
  assert.throws(() => runTool(process.execPath, ['-e', 'console.error("boom"); process.exit(2)']), /boom/);
  assert.throws(() => runTool('definitely-not-a-real-command-xyz', []), /failed/);
});
