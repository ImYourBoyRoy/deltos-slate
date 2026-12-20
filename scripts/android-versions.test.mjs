import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openWithFilters, patchManifest } from './android-versions.mjs';

const manifest = `<manifest>
    <application>
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

test('the open-with block is inserted inside the activity exactly once', () => {
  const patched = patchManifest(manifest);
  assert.ok(patched.indexOf('markdown-desktop-open-with:begin') < patched.indexOf('</activity>'));
  assert.equal(patched.split('markdown-desktop-open-with:begin').length - 1, 1);
  assert.ok(patched.includes('android.intent.action.MAIN'), 'existing filters are kept');
  assert.equal(patchManifest(patched), patched, 'idempotent');
});

test('a stale managed block is replaced, not duplicated', () => {
  const stale = manifest.replace(
    '</activity>',
    '<!-- markdown-desktop-open-with:begin (old) -->\n<intent-filter/>\n<!-- markdown-desktop-open-with:end -->\n</activity>',
  );
  const patched = patchManifest(stale);
  assert.equal(patched.split('markdown-desktop-open-with:begin').length - 1, 1);
  assert.ok(!patched.includes('<intent-filter/>'));
  assert.ok(patched.includes('android.intent.action.SEND_MULTIPLE'));
});

test('a changed template fails loudly', () => {
  assert.throws(() => patchManifest('<manifest></manifest>'), /no <activity>/);
  assert.throws(() => patchManifest(`${manifest.replace('</activity>', '<!-- markdown-desktop-open-with:begin (x) -->\n</activity>')}`), /unterminated/);
});

test('filters accept only content URIs for Markdown types and extensions', () => {
  const filters = openWithFilters();
  assert.equal((filters.match(/<intent-filter>/g) ?? []).length, 3);
  assert.equal((filters.match(/<\/intent-filter>/g) ?? []).length, 3);
  for (const mime of ['text/markdown', 'text/x-markdown', 'text/plain']) assert.ok(filters.includes(`android:mimeType="${mime}"`), mime);
  assert.ok(filters.includes('android.intent.action.VIEW') && filters.includes('android.intent.action.SEND'));
  assert.ok(!filters.includes('android:scheme="file"'), 'file: URIs are never accepted');
  // aapt needs the glob escape doubled, like the generated file-association filter.
  assert.ok(filters.includes('android:pathPattern=".*\\\\.md"'));
  assert.ok(filters.includes('android:pathPattern=".*\\\\..*\\\\.markdown"'));
});

test('the Kotlin plugin matches the generated app package and Rust class name', () => {
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/FileIntentPlugin.kt', import.meta.url), 'utf8');
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  assert.match(kotlin, new RegExp(`^package ${config.identifier.replaceAll('.', '\\.')}$`, 'm'));
  assert.match(kotlin, /class FileIntentPlugin\(private val activity: Activity\) : Plugin\(activity\)/);
  const rust = readFileSync(new URL('../src-tauri/src/mobile_intents.rs', import.meta.url), 'utf8');
  assert.ok(rust.includes('const PLUGIN_CLASS: &str = "FileIntentPlugin";'));
  assert.ok(kotlin.includes('fun setEventHandler(invoke: Invoke)') && rust.includes('"setEventHandler"'));
});
