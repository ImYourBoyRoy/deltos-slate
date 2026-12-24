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
 * It also installs the launcher/splash artwork, splash themes, the predictive-back
 * opt-in and the system-chrome plugin (ARCHITECTURE.md, "Android system chrome"), and
 * the "Open with" / "Share to" support the generated project
 * lacks: the intent filters in AndroidManifest.xml and the Kotlin half of the
 * file-intent plugin (src-tauri/mobile-android/FileIntentPlugin.kt, consumed by
 * src-tauri/src/mobile_intents.rs). See ARCHITECTURE.md, "Mobile file handling".
 *
 * Update the table when a newer stable release ships (stable only; no alpha,
 * beta or RC). Last reviewed against Google Maven, Maven Central and
 * services.gradle.org on 2026-12-19.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  coreSplashscreen: '1.2.0',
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

/**
 * Copy a Kotlin source from src-tauri/mobile-android into the generated app module
 * (its package must match the generated MainActivity).
 */
function installKotlinSource(root, name, changed) {
  const source = readFileSync(new URL(`../src-tauri/mobile-android/${name}`, import.meta.url), 'utf8');
  const sourcePackage = /^package\s+([\w.]+)/m.exec(source)?.[1];
  const javaRoot = new URL('app/src/main/java/', root);
  const mainActivity = sourcePackage && new URL(`${sourcePackage.replaceAll('.', '/')}/MainActivity.kt`, javaRoot);
  if (!sourcePackage || !mainActivity || !existsSync(mainActivity)) {
    throw new Error(`${name} package (${sourcePackage ?? 'none'}) does not match the generated MainActivity; re-run \`pnpm tauri android init --ci\``);
  }
  const target = new URL(name, new URL(`${sourcePackage.replaceAll('.', '/')}/`, javaRoot));
  mkdirSync(new URL('./', target), { recursive: true });
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  if (existing !== source) {
    writeFileSync(target, source);
    changed.push(`app/src/main/java/${sourcePackage.replaceAll('.', '/')}/${name}`);
  }
}

const THEME_BEGIN = '<!-- markdown-desktop-window:begin (managed by scripts/android-versions.mjs; do not edit) -->';
const THEME_END = '<!-- markdown-desktop-window:end -->';
/** App background colours (src/styles/app-shell.css --app-bg), painted before the webview. */
export const WINDOW_BACKGROUNDS = { light: '#FFF2EFE8', dark: '#FF111214' };

/**
 * The window shows its theme background until the webview paints its first frame;
 * the Material default is a lavender surface that flashes on every cold start.
 * Pure and idempotent: replaces the managed block, or the template's placeholder comment.
 */
export function patchTheme(xml, color) {
  const block = [
    THEME_BEGIN,
    `        <item name="android:windowBackground">${color}</item>`,
    `        <item name="android:colorBackground">${color}</item>`,
    `        ${THEME_END}`,
  ].join('\n');
  const managed = /<!-- markdown-desktop-window:begin[\s\S]*?markdown-desktop-window:end -->/;
  if (managed.test(xml)) return xml.replace(managed, () => block);
  if (xml.includes('markdown-desktop-window:begin')) throw new Error('themes.xml: unterminated window block');
  const placeholder = /<!-- Customize your theme here\. -->/;
  if (!placeholder.test(xml)) throw new Error('themes.xml: template changed, no placeholder to patch');
  return xml.replace(placeholder, () => block);
}

/** Add (or re-pin) the splash-screen dependency after the lifecycle one. Pure and idempotent. */
export function ensureSplashDependency(gradle) {
  const line = `implementation("androidx.core:core-splashscreen:${ANDROID_VERSIONS.coreSplashscreen}")`;
  if (/androidx\.core:core-splashscreen:[\d.]+/.test(gradle)) {
    return gradle.replace(/implementation\("androidx\.core:core-splashscreen:[\d.]+"\)/, line);
  }
  const anchor = /^([ \t]*)implementation\("androidx\.lifecycle:lifecycle-process:[\d.]+"\)/m;
  if (!anchor.test(gradle)) throw new Error('app/build.gradle.kts: template changed, no dependency anchor for core-splashscreen');
  return gradle.replace(anchor, (match, indent) => `${match}\n${indent}${line}`);
}

const BACK_ATTRIBUTE = 'android:enableOnBackInvokedCallback="true"';
const STARTING_THEME = '@style/Theme.markdown_desktop.Starting';

/**
 * Manifest attributes this app owns: predictive back (the Back gesture shows the
 * system animation whenever the web back-guard has nothing to close, and the
 * back-guard's history entries make Tauri's AppPlugin take the gesture while an
 * overlay is open) and the splash theme on the activity. Pure and idempotent.
 */
export function patchManifestAttributes(xml) {
  let next = xml;
  const application = /<application\b[^>]*>/.exec(next);
  const activity = /<activity\b[^>]*>/.exec(next);
  if (!application || !activity) throw new Error('AndroidManifest.xml: template changed, no <application>/<activity> to patch');
  if (!application[0].includes('android:enableOnBackInvokedCallback')) {
    const tag = application[0].replace(/\s*>$/, `\n        ${BACK_ATTRIBUTE}>`);
    next = next.replace(application[0], () => tag);
  } else if (!application[0].includes(BACK_ATTRIBUTE)) {
    throw new Error('AndroidManifest.xml: enableOnBackInvokedCallback must be "true"');
  }
  const currentActivity = /<activity\b[^>]*>/.exec(next)[0];
  if (/android:theme="/.test(currentActivity)) {
    next = next.replace(currentActivity, () => currentActivity.replace(/android:theme="[^"]*"/, `android:theme="${STARTING_THEME}"`));
  } else {
    next = next.replace(currentActivity, () => currentActivity.replace(/\s*>$/, `\n            android:theme="${STARTING_THEME}">`));
  }
  // A system font-size or display-size change must not recreate the activity: that
  // reloads the WebView and drops the open document. The WebView applies both itself.
  const withConfig = /<activity\b[^>]*>/.exec(next)[0];
  const configChanges = /android:configChanges="([^"]*)"/.exec(withConfig);
  if (configChanges) {
    const present = new Set(configChanges[1].split('|'));
    const missing = ['fontScale', 'density', 'layoutDirection'].filter((name) => !present.has(name));
    if (missing.length) {
      next = next.replace(withConfig, () => withConfig.replace(configChanges[0], `android:configChanges="${[...present, ...missing].join('|')}"`));
    }
  }
  return next;
}

/**
 * Splash palettes, nearest page colour wins on Android 13+ (the Kotlin
 * `SystemChrome.SPLASH_PALETTE` carries the same ids and colours; a test
 * compares them). These are the `--app-bg` values in src/styles/themes.css; `Light` and
 * `Dark` are also the day/night default below.
 */
export const SPLASH_PALETTE = [
  ['Light', '#F2EFE8'], // paper (and System by day)
  ['Sepia', '#EBE1C9'],
  ['Mist', '#E9EDF2'],
  ['White', '#FFFFFF'], // high contrast light
  ['Dark', '#111214'], // ink (and System at night)
  ['Slate', '#12161C'],
  ['Black', '#000000'], // black and high contrast dark
];

const argb = (hex) => `#FF${hex.slice(1)}`;

/** `values/splash.xml`: the starting theme (icon on the theme background) plus one variant per palette entry. */
export function splashStyles() {
  const variants = SPLASH_PALETTE.map(
    ([id, hex]) => `    <style name="Theme.markdown_desktop.Starting.${id}">\n        <item name="windowSplashScreenBackground">${argb(hex)}</item>\n    </style>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/android-versions.mjs; do not edit. -->
<resources>
    <color name="splash_background">${WINDOW_BACKGROUNDS.light}</color>
    <!-- One splash on every API level (androidx core-splashscreen): the app icon on the theme background. -->
    <style name="Theme.markdown_desktop.Starting" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">@color/splash_background</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/ic_splash_icon</item>
        <item name="postSplashScreenTheme">@style/Theme.markdown_desktop</item>
    </style>
${variants}
</resources>
`;
}

export function splashNightColors() {
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/android-versions.mjs; do not edit. -->
<resources>
    <color name="splash_background">${WINDOW_BACKGROUNDS.dark}</color>
</resources>
`;
}

/** Copy the committed launcher/splash resources (scripts/android-icons.mjs) into the generated app. */
function installResources(root, changed) {
  const source = new URL('../src-tauri/mobile-android/res/', import.meta.url);
  if (!existsSync(source)) throw new Error('src-tauri/mobile-android/res is missing; run `node scripts/android-icons.mjs`');
  const target = new URL('app/src/main/res/', root);
  cpSync(source, target, { recursive: true, force: true });
  changed.push('app/src/main/res (launcher and splash artwork)');
  for (const [relative, text] of [
    ['values/splash.xml', splashStyles()],
    ['values-night/splash.xml', splashNightColors()],
  ]) {
    const file = new URL(relative, target);
    mkdirSync(new URL('./', file), { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) {
      writeFileSync(file, text);
      changed.push(`app/src/main/res/${relative}`);
    }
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
  const gradleFile = new URL('app/build.gradle.kts', root);
  const gradleBefore = readFileSync(gradleFile, 'utf8');
  const gradleAfter = ensureSplashDependency(gradleBefore);
  if (gradleAfter !== gradleBefore) {
    writeFileSync(gradleFile, gradleAfter);
    changed.push('app/build.gradle.kts');
  }
  const manifest = new URL('app/src/main/AndroidManifest.xml', root);
  const manifestBefore = readFileSync(manifest, 'utf8');
  const manifestAfter = patchManifestAttributes(patchManifest(manifestBefore));
  if (manifestAfter !== manifestBefore) {
    writeFileSync(manifest, manifestAfter);
    changed.push('app/src/main/AndroidManifest.xml');
  }
  for (const [relative, color] of [
    ['app/src/main/res/values/themes.xml', WINDOW_BACKGROUNDS.light],
    ['app/src/main/res/values-night/themes.xml', WINDOW_BACKGROUNDS.dark],
  ]) {
    const file = new URL(relative, root);
    const before = readFileSync(file, 'utf8');
    const after = patchTheme(before, color);
    if (after !== before) {
      writeFileSync(file, after);
      changed.push(relative);
    }
  }
  installResources(root, changed);
  installKotlinSource(root, 'FileIntentPlugin.kt', changed);
  installKotlinSource(root, 'SystemChromePlugin.kt', changed);
  installKotlinSource(root, 'MainActivity.kt', changed);
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = applyAndroidVersions();
  console.log(changed.length ? `Updated Android build versions in: ${changed.join(', ')}` : 'Android build versions already current.');
}
