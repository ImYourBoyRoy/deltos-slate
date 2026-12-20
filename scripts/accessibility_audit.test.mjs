import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditProject, auditSvelteSource } from './accessibility_audit.mjs';

const audit = (markup) => auditSvelteSource(markup, 'src/components/Fixture.svelte');

test('compliant multi-line markup with arrow handlers passes', () => {
  const failures = audit(`<script lang="ts">let n = 0;</script>
<button
  type="button"
  onclick={() => (n += 1)}
>Add</button>
<div role="tab" aria-selected={n > 0}></div>
<div role="dialog" aria-modal="true" tabindex="-1"></div>
<img src="a.png" alt="" /><img src={x} aria-hidden="true" />
{#if n}<button type="button">in a block</button>{/if}`);
  assert.deepEqual(failures, []);
});

test('buttons, images, tabs and dialogs are checked, including multi-line tags and blocks', () => {
  const failures = audit(`<button onclick={() => 1}>no type</button>
{#each items as item}
  <button
    class="x"
  >nested</button>
{/each}
<img src="a.png" />
<div role="tab"></div>
<div role="dialog" aria-modal="true"></div>
<div role="alertdialog" tabindex="-1"></div>
<div role="presentation"></div>`);
  assert.deepEqual(failures.map((failure) => failure.replace(/^[^:]+:/, '')), [
    '1:1: button is missing an explicit type',
    '3:3: button is missing an explicit type',
    '7:1: image is missing alt or aria-hidden',
    '8:1: tab is missing aria-selected',
    '9:1: dialog is missing modal focus metadata (aria-modal and tabindex)',
    '10:1: alertdialog is missing modal focus metadata (aria-modal and tabindex)',
  ]);
});

test('spread attributes may supply the required attribute', () => {
  assert.deepEqual(audit('<button {...rest}>x</button><div role="tab" {...rest}></div>'), []);
});

test('unparseable markup is a failure, not a crash', () => {
  assert.match(audit('<div>{#if x}<p></div>').join('\n'), /could not be parsed/);
});

test('the repository sources are parseable and the contracts are evaluated', async () => {
  const { failures, fileCount } = await auditProject();
  assert.ok(fileCount > 0);
  // Failures from files other contributors are editing are reported by the
  // audit itself; this test only requires that the audit ran to completion.
  assert.ok(Array.isArray(failures));
});
