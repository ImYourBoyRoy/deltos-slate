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

test('window background block is inserted once, replaced on change, and fails loudly when the template changes', async () => {
  const { patchTheme, WINDOW_BACKGROUNDS } = await import('./android-versions.mjs');
  const theme = '<resources>\n    <style name="Theme.x">\n        <!-- Customize your theme here. -->\n    </style>\n</resources>\n';
  const light = patchTheme(theme, WINDOW_BACKGROUNDS.light);
  assert.ok(light.includes(`<item name="android:windowBackground">${WINDOW_BACKGROUNDS.light}</item>`));
  assert.equal(patchTheme(light, WINDOW_BACKGROUNDS.light), light, 'idempotent');
  const dark = patchTheme(light, WINDOW_BACKGROUNDS.dark);
  assert.equal(dark.split('markdown-desktop-window:begin').length - 1, 1);
  assert.ok(!dark.includes(WINDOW_BACKGROUNDS.light));
  assert.throws(() => patchTheme('<resources/>', '#FF000000'), /template changed/);
  assert.throws(() => patchTheme('<!-- markdown-desktop-window:begin (x) -->', '#FF000000'), /unterminated/);
});

test('MainActivity template matches the app package, enables edge-to-edge and never leaves a finished activity\'s process alive', () => {
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/MainActivity.kt', import.meta.url), 'utf8');
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  assert.match(kotlin, new RegExp(`^package ${config.identifier.replaceAll('.', '\\.')}$`, 'm'));
  assert.match(kotlin, /class MainActivity : TauriActivity\(\)/);
  assert.ok(kotlin.includes('enableEdgeToEdge()'));
  assert.match(kotlin, /isFinishing[\s\S]*killProcess/);
  assert.match(kotlin, /savedInstanceState != null[\s\S]*FileIntentPlugin\.HANDLED_EXTRA/);
});

test('the Markdown picker is a Rust-called ACTION_OPEN_DOCUMENT with an explicit MIME list', () => {
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/FileIntentPlugin.kt', import.meta.url), 'utf8');
  const rust = readFileSync(new URL('../src-tauri/src/mobile_intents.rs', import.meta.url), 'utf8');
  const paths = readFileSync(new URL('../src-tauri/src/store_paths.rs', import.meta.url), 'utf8');
  assert.ok(kotlin.includes('fun pickMarkdown(invoke: Invoke)') && rust.includes('"pickMarkdown"'));
  assert.ok(kotlin.includes('Intent.ACTION_OPEN_DOCUMENT') && kotlin.includes('Intent.CATEGORY_OPENABLE'));
  assert.ok(kotlin.includes('Intent.EXTRA_MIME_TYPES'));
  for (const type of ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream']) {
    assert.ok(kotlin.includes(`"${type}"`), `${type} is offered`);
  }
  assert.ok(kotlin.includes('@ActivityCallback') && kotlin.includes('fun pickMarkdownResult(invoke: Invoke, result: ActivityResult)'));
  assert.ok(kotlin.includes('startActivityForResult(invoke, intent, "pickMarkdownResult")'));
  assert.ok(paths.includes('pick_markdown_document'), 'choose_file routes Android Open Markdown to the plugin');
});

test('the file-intent plugin consumes each intent once and ignores history launches', () => {
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/FileIntentPlugin.kt', import.meta.url), 'utf8');
  assert.ok(kotlin.includes('FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY'));
  assert.ok(kotlin.includes('HANDLED_EXTRA'));
});

test('manifest attributes: predictive back on the application, splash theme on the activity, idempotent', async () => {
  const { patchManifestAttributes } = await import('./android-versions.mjs');
  const xml = '<manifest>\n    <application\n        android:icon="@mipmap/ic_launcher">\n        <activity\n            android:name=".MainActivity"\n            android:exported="true">\n        </activity>\n    </application>\n</manifest>\n';
  const patched = patchManifestAttributes(xml);
  assert.ok(patched.includes('android:enableOnBackInvokedCallback="true"'));
  assert.ok(patched.includes('android:theme="@style/Theme.markdown_desktop.Starting"'));
  assert.equal(patchManifestAttributes(patched), patched);
  const themed = patchManifestAttributes(xml.replace('android:exported="true"', 'android:exported="true" android:theme="@style/Other"'));
  assert.ok(!themed.includes('@style/Other'));
  assert.throws(() => patchManifestAttributes(patched.replace('enableOnBackInvokedCallback="true"', 'enableOnBackInvokedCallback="false"')), /must be "true"/);
  assert.throws(() => patchManifestAttributes('<manifest></manifest>'), /template changed/);
  const configured = patchManifestAttributes(xml.replace('android:exported="true"', 'android:exported="true" android:configChanges="orientation|screenSize"'));
  assert.ok(/configChanges="orientation\|screenSize\|fontScale\|density\|layoutDirection"/.test(configured), 'font and display size changes keep the activity (and the open document)');
  assert.equal(patchManifestAttributes(configured), configured);
});

test('splash styles: one starting theme on the compat splash, one variant per palette entry, matching the Kotlin palette', async () => {
  const { SPLASH_PALETTE, splashStyles, splashNightColors, WINDOW_BACKGROUNDS } = await import('./android-versions.mjs');
  const styles = splashStyles();
  assert.ok(styles.includes('parent="Theme.SplashScreen"'));
  assert.ok(styles.includes('postSplashScreenTheme'));
  for (const [id, hex] of SPLASH_PALETTE) assert.ok(styles.includes(`Theme.markdown_desktop.Starting.${id}"`) && styles.includes(`#FF${hex.slice(1)}`), id);
  assert.ok(splashNightColors().includes(WINDOW_BACKGROUNDS.dark));
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/SystemChromePlugin.kt', import.meta.url), 'utf8');
  for (const [id, hex] of SPLASH_PALETTE) {
    assert.ok(kotlin.includes(`"${id}" to 0x${hex.slice(1)}`), `Kotlin palette entry ${id}`);
  }
});

test('the system-chrome plugin matches the app package and the Rust class and command names', () => {
  const kotlin = readFileSync(new URL('../src-tauri/mobile-android/SystemChromePlugin.kt', import.meta.url), 'utf8');
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  assert.match(kotlin, new RegExp(`^package ${config.identifier.replaceAll('.', '\\.')}$`, 'm'));
  assert.match(kotlin, /class SystemChromePlugin\(private val activity: Activity\) : Plugin\(activity\)/);
  const rust = readFileSync(new URL('../src-tauri/src/mobile_chrome.rs', import.meta.url), 'utf8');
  assert.ok(rust.includes('const PLUGIN_CLASS: &str = "SystemChromePlugin";'));
  assert.ok(kotlin.includes('fun setChrome(invoke: Invoke)') && rust.includes('"setChrome"'));
  const main = readFileSync(new URL('../src-tauri/mobile-android/MainActivity.kt', import.meta.url), 'utf8');
  assert.ok(main.includes('installSplashScreen()') && main.includes('SystemChrome.restore(this)'));
});

test('launcher resources are current and the splash icon is padded artwork', async () => {
  const { check } = await import('./android-icons.mjs');
  assert.deepEqual(check(), []);
});

test('the splash-screen dependency is added once and re-pinned, never duplicated', async () => {
  const { ensureSplashDependency, ANDROID_VERSIONS } = await import('./android-versions.mjs');
  const gradle = 'dependencies {\n    implementation("androidx.lifecycle:lifecycle-process:2.11.1")\n    testImplementation("junit:junit:4.13.2")\n}\n';
  const added = ensureSplashDependency(gradle);
  assert.ok(added.includes(`implementation("androidx.core:core-splashscreen:${ANDROID_VERSIONS.coreSplashscreen}")`));
  assert.equal(ensureSplashDependency(added), added);
  assert.equal(added.split('core-splashscreen').length - 1, 1);
  assert.ok(ensureSplashDependency(added.replace(ANDROID_VERSIONS.coreSplashscreen, '1.0.0')).includes(ANDROID_VERSIONS.coreSplashscreen));
  assert.throws(() => ensureSplashDependency('dependencies {}'), /no dependency anchor/);
});
