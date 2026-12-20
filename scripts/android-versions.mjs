#!/usr/bin/env node
// ./scripts/android-versions.mjs
/**
 * Bring the generated Android project to the current stable build toolchain.
 *
 * `tauri android init` writes `src-tauri/gen/android` from templates that trail
 * the newest stable Gradle, AGP, Kotlin and AndroidX releases. That folder is
 * generated and Git-ignored, so versions are pinned here instead and re-applied
 * after every init: `pnpm android:init`. Idempotent; fails loudly if a template
 * changes shape so a stale pin is never silently skipped.
 *
 * It also installs the "Open with" / "Share to" support the generated project
 * lacks: the intent filters in AndroidManifest.xml and the Kotlin half of the
 * file-intent plugin (src-tauri/mobile-android/FileIntentPlugin.kt, consumed by
 * src-tauri/src/mobile_intents.rs). See ARCHITECTURE.md, "Mobile file handling".
 *
 * Update the table when a newer stable release ships (stable only; no alpha,
 * beta or RC). Last reviewed against Google Maven, Maven Central and
 * services.gradle.org on 2026-12-19.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ANDROID_VERSIONS = {
  gradle: '9.9.4',
  agp: '9.5.3',
  kotlin: '2.5.0',
  webkit: '1.18.0',
  appcompat: '1.8.0',
  activityKtx: '1.13.1',
  material: '1.14.0',
  lifecycleProcess: '2.11.1',
  testJunit: '1.3.0',
  espresso: '3.7.0',
  java: '17',
};

const project = new URL('../src-tauri/gen/android/', import.meta.url);

/** @type {Array<[string, Array<[RegExp, string]>]>} */
const edits = [
  ['gradle/wrapper/gradle-wrapper.properties', [
    [/gradle-[\d.]+-bin\.zip/, `gradle-${ANDROID_VERSIONS.gradle}-bin.zip`],
  ]],
  ['build.gradle.kts', [
    [/(com\.android\.tools\.build:gradle:)[\d.]+/, `$1${ANDROID_VERSIONS.agp}`],
    [/(kotlin-gradle-plugin:)[\d.]+/, `$1${ANDROID_VERSIONS.kotlin}`],
  ]],
  ['buildSrc/build.gradle.kts', [
    [/(com\.android\.tools\.build:gradle:)[\d.]+/, `$1${ANDROID_VERSIONS.agp}`],
  ]],
  ['app/build.gradle.kts', [
    [/(androidx\.webkit:webkit:)[\d.]+/, `$1${ANDROID_VERSIONS.webkit}`],
    [/(androidx\.appcompat:appcompat:)[\d.]+/, `$1${ANDROID_VERSIONS.appcompat}`],
    [/(androidx\.activity:activity-ktx:)[\d.]+/, `$1${ANDROID_VERSIONS.activityKtx}`],
    [/(com\.google\.android\.material:material:)[\d.]+/, `$1${ANDROID_VERSIONS.material}`],
    [/(androidx\.lifecycle:lifecycle-process:)[\d.]+/, `$1${ANDROID_VERSIONS.lifecycleProcess}`],
    [/(androidx\.test\.ext:junit:)[\d.]+/, `$1${ANDROID_VERSIONS.testJunit}`],
    [/(androidx\.test\.espresso:espresso-core:)[\d.]+/, `$1${ANDROID_VERSIONS.espresso}`],
    [/sourceCompatibility = JavaVersion\.VERSION_[\dA-Z_]+/, `sourceCompatibility = JavaVersion.VERSION_${ANDROID_VERSIONS.java}`],
    [/targetCompatibility = JavaVersion\.VERSION_[\dA-Z_]+/, `targetCompatibility = JavaVersion.VERSION_${ANDROID_VERSIONS.java}`],
    [/jvmTarget = JvmTarget\.JVM_[\dA-Z_]+/, `jvmTarget = JvmTarget.JVM_${ANDROID_VERSIONS.java}`],
  ]],
];

const OPEN_WITH_BEGIN = '<!-- markdown-desktop-open-with:begin (managed by scripts/android-versions.mjs; do not edit) -->';
const OPEN_WITH_END = '<!-- markdown-desktop-open-with:end -->';
const MARKDOWN_MIME_TYPES = ['text/markdown', 'text/x-markdown', 'text/plain'];
const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkdown'];

/**
 * Simple-glob path patterns (Android's matcher has no alternation, and `.*\.md`
 * misses names with extra dots). Each backslash is doubled because aapt reads
 * `\\` in the manifest as the single escape the matcher needs.
 */
function extensionPatterns() {
  const patterns = [];
  for (const extension of MARKDOWN_EXTENSIONS) {
    for (let dots = 0; dots <= 3; dots += 1) {
      patterns.push(`.*${'\\\\..*'.repeat(dots)}\\\\.${extension}`);
    }
  }
  return patterns;
}

/**
 * The intent filters that make the app a handler for Markdown documents:
 * VIEW by MIME type, VIEW by file extension (providers that report a generic
 * type), and SEND / SEND_MULTIPLE for the share sheet. Only `content:` URIs are
 * accepted; Rust never reads a `file:` URI from another app.
 */
export function openWithFilters() {
  const mimes = MARKDOWN_MIME_TYPES.map((type) => `                <data android:mimeType="${type}" />`).join('\n');
  const patterns = extensionPatterns().map((pattern) => `                <data android:pathPattern="${pattern}" />`).join('\n');
  return [
    OPEN_WITH_BEGIN,
    '            <intent-filter>',
    '                <action android:name="android.intent.action.VIEW" />',
    '                <category android:name="android.intent.category.DEFAULT" />',
    '                <category android:name="android.intent.category.BROWSABLE" />',
    '                <data android:scheme="content" />',
    mimes,
    '            </intent-filter>',
    '            <intent-filter>',
    '                <action android:name="android.intent.action.VIEW" />',
    '                <category android:name="android.intent.category.DEFAULT" />',
    '                <category android:name="android.intent.category.BROWSABLE" />',
    '                <data android:scheme="content" android:host="*" android:mimeType="*/*" />',
    patterns,
    '            </intent-filter>',
    '            <intent-filter>',
    '                <action android:name="android.intent.action.SEND" />',
    '                <action android:name="android.intent.action.SEND_MULTIPLE" />',
    '                <category android:name="android.intent.category.DEFAULT" />',
    mimes,
    '            </intent-filter>',
    `            ${OPEN_WITH_END}`,
  ].join('\n');
}

/** Insert (or replace) the managed intent-filter block inside `<activity>`. Pure and idempotent. */
export function patchManifest(xml) {
  const block = openWithFilters();
  const managed = /<!-- markdown-desktop-open-with:begin[\s\S]*?markdown-desktop-open-with:end -->/;
  if (managed.test(xml)) return xml.replace(managed, () => block.trimStart());
  if (xml.includes('markdown-desktop-open-with:begin')) {
    throw new Error('AndroidManifest.xml: unterminated open-with block');
  }
  const close = xml.indexOf('</activity>');
  if (close === -1 || !xml.includes('<activity')) {
    throw new Error('AndroidManifest.xml: template changed, no <activity> to patch');
  }
  const indent = '            ';
  return `${xml.slice(0, close).trimEnd()}\n${indent}${block.trimStart()}\n        ${xml.slice(close)}`;
}

/** Copy the file-intent plugin into the generated app module (package must match MainActivity). */
function installFileIntentPlugin(root, changed) {
  const source = readFileSync(new URL('../src-tauri/mobile-android/FileIntentPlugin.kt', import.meta.url), 'utf8');
  const sourcePackage = /^package\s+([\w.]+)/m.exec(source)?.[1];
  const javaRoot = new URL('app/src/main/java/', root);
  const mainActivity = sourcePackage && new URL(`${sourcePackage.replaceAll('.', '/')}/MainActivity.kt`, javaRoot);
  if (!sourcePackage || !mainActivity || !existsSync(mainActivity)) {
    throw new Error(`FileIntentPlugin.kt package (${sourcePackage ?? 'none'}) does not match the generated MainActivity; re-run \`pnpm tauri android init --ci\``);
  }
  const target = new URL('FileIntentPlugin.kt', new URL(`${sourcePackage.replaceAll('.', '/')}/`, javaRoot));
  mkdirSync(new URL('./', target), { recursive: true });
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  if (existing !== source) {
    writeFileSync(target, source);
    changed.push(`app/src/main/java/${sourcePackage.replaceAll('.', '/')}/FileIntentPlugin.kt`);
  }
}

export function applyAndroidVersions(root = project) {
  if (!existsSync(new URL('settings.gradle', root))) {
    throw new Error('src-tauri/gen/android is missing; run `pnpm tauri android init --ci` first');
  }
  const changed = [];
  for (const [relative, replacements] of edits) {
    const file = new URL(relative, root);
    const original = readFileSync(file, 'utf8');
    let next = original;
    for (const [pattern, replacement] of replacements) {
      if (!pattern.test(next)) throw new Error(`${relative}: template changed, no match for ${pattern}`);
      next = next.replace(pattern, replacement);
    }
    if (next !== original) {
      writeFileSync(file, next);
      changed.push(relative);
    }
  }
  const manifest = new URL('app/src/main/AndroidManifest.xml', root);
  const manifestBefore = readFileSync(manifest, 'utf8');
  const manifestAfter = patchManifest(manifestBefore);
  if (manifestAfter !== manifestBefore) {
    writeFileSync(manifest, manifestAfter);
    changed.push('app/src/main/AndroidManifest.xml');
  }
  installFileIntentPlugin(root, changed);
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = applyAndroidVersions();
  console.log(changed.length ? `Updated Android build versions in: ${changed.join(', ')}` : 'Android build versions already current.');
}
