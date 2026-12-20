import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const inventory = fileURLToPath(new URL('./architecture_inventory.mjs', import.meta.url));

/** A tiny synthetic project using files that already have curated summaries. */
function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-architecture-'));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  write('ARCHITECTURE.md', '# Architecture\n\nIntro.\n\n## Current architecture checkpoint\n\nBody.\n');
  write('src/main.ts', 'export {};\n');
  write('src/App.svelte', '<script lang="ts"></script>\n');
  write('src/lib/example.test.ts', 'export {};\n');
  write('scripts/build_app.mjs', 'export {};\n');
  return { root, write };
}

function run(root, ...args) {
  return spawnSync(process.execPath, [inventory, `--root=${root}`, ...args], { encoding: 'utf8' });
}

const cleanup = (root) => {
  const resolved = path.resolve(root);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('markdown-architecture-'));
  fs.rmSync(resolved, { recursive: true, force: true });
};

test('refresh then check passes with either line-ending convention and ignores local continuity files', () => {
  const { root, write } = makeProject();
  try {
    assert.equal(run(root).status, 0);
    assert.equal(run(root, '--check').status, 0);
    for (const file of ['src/main.ts', 'src/App.svelte', 'src/lib/example.test.ts', 'scripts/build_app.mjs']) {
      fs.writeFileSync(path.join(root, file), fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\n', '\r\n'));
    }
    write('AGENTS.md', 'Local instructions do not affect the published inventory.');
    write('MEMORY.md', 'Local memory does not affect the published inventory.');
    assert.equal(run(root, '--check').status, 0);
    assert.ok(!fs.readFileSync(path.join(root, 'ARCHITECTURE.md'), 'utf8').includes('| `MEMORY.md` |'));
  } finally { cleanup(root); }
});

test('check tolerates line and byte drift but not file-set drift', () => {
  const { root, write } = makeProject();
  try {
    assert.equal(run(root).status, 0);

    // Editing a listed file changes its counts only: still passes.
    write('src/main.ts', `export {};\n${'// padding\n'.repeat(50)}`);
    const drifted = run(root, '--check');
    assert.equal(drifted.status, 0, drifted.stderr);

    // A new test file is auto-summarised but not yet listed in the document.
    write('src/lib/another.test.ts', 'export {};\n');
    const added = run(root, '--check');
    assert.equal(added.status, 1);
    assert.match(added.stderr, /not listed: src\/lib\/another\.test\.ts/);

    // Refreshing records it; deleting a listed file then leaves a stale row.
    assert.equal(run(root).status, 0);
    assert.equal(run(root, '--check').status, 0);
    fs.rmSync(path.join(root, 'src/lib/another.test.ts'));
    const removed = run(root, '--check');
    assert.equal(removed.status, 1);
    assert.match(removed.stderr, /stale entry.*another\.test\.ts/);
  } finally { cleanup(root); }
});

test('a maintained source file without a curated summary is reported', () => {
  const { root, write } = makeProject();
  try {
    write('src/lib/brand-new-module.ts', 'export {};\n');
    const result = run(root, '--check');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing architecture summary[\s\S]*src\/lib\/brand-new-module\.ts/);
  } finally { cleanup(root); }
});
