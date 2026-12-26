# Android / mobile status

Deltos Slate ships an Android build from the same Tauri 2 / Rust / Svelte
codebase. This file tracks what is done and what is still open; the durable
design lives in `ARCHITECTURE.md` ("Mobile file handling" and "Android system
chrome, splash, back and HTTPS").

## Product contract

- One document surface at a time (Read, Write or
  Raw), sheets and drawers instead of desktop panes, no workspace folders.
- Markdown source stays authoritative; rendering, source maps, selection,
  recovery and atomic saves are the desktop code paths.
- Privileged work (files, URIs, remote assets, TLS) stays in Rust. The webview
  never sees a content URI.

## Done (verified on the x86_64 emulator unless noted)

- Writing, checked on a OnePlus (Android 14) with its own keyboard on
  2026-12-25: one-tap new document, typing on after Enter, lists, tick boxes,
  a table typed by hand, the `/` menu, saving by itself (also after a forced
  stop), naming a document after its first line, search, My documents and
  Earlier versions. Landscape was checked the same day on an emulator
  (Android 17, 1080 x 2400): writing with the keyboard open, the `/` list,
  search, Split, and turning the screen in Read, Write and Split. Not checked:
  the Android backup rules, and a tablet.
- On the OnePlus on 2026-12-25, held sideways: the opening animation, the
  landscape layout, the rotation lock (also after a restart), the library with
  tags and groups, a Word and an Excel file opened from another app and saved,
  and **Backup and sync** to an SFTP test server: first backup, backup after a
  restart, restore and removal. Not checked: a real NAS or Nextcloud, and picking
  Google files from Drive.
- **Backup while the app is closed**, on the OnePlus on 2026-12-25 with an
  encrypted Samba test server: after leaving with Home (process then ended) and
  with Back, Android started the backup itself about a minute later, without
  opening the window. Changed documents arrived and the replaced ones were kept.
  Not checked: the hourly run overnight, battery saver, the retry after a server
  was away, Android 17's question about the local network, and signing in to
  Google (needs `docs/GOOGLE-DRIVE.md`).

- Generated Android project with pinned stable toolchain
  (`scripts/android-versions.mjs`, `pnpm android:init`).
- Phone layout policy (`compact` portrait / `short` landscape), top app bar,
  bottom sheets, document switcher, docked edit bar, drawers.
- Import model for picked files, Open with and Share to (VIEW / SEND /
  SEND_MULTIPLE), Save As as an export, private imports with cleanup.
- Open Markdown picker limited to Markdown-capable types (in-repo Kotlin
  `pickMarkdown`, `ACTION_OPEN_DOCUMENT` with an explicit MIME list; the dialog
  plugin's `*/*` fallback listed every file). A non-Markdown display name is
  refused by Rust with a clear message. Checked on the emulator: the picker
  opens and a `.md` opens from it. Not yet checked: refusing a `.txt`.
- Save updates the original. Checked on the emulator with a file in Downloads:
  the edit reached the original, and an original changed by something else was
  left alone with a message. Not yet checked: Google Drive or another cloud
  provider, access after a restart, and opening a `.textpack`.
- My documents: folders, search, create, rename, move, duplicate, recoverable
  delete, and a kept copy of any opened file (`mobile_library.rs`,
  `scripts/phone_library_browser.mjs`). Share sheet and Print / Save as PDF.
- New document from a template, and Export for offline use, in the app menu.
- Phone chrome rework (first real-phone feedback): the 3-dot menu is gone; the
  hamburger opens a left slide-in app menu (`AppMenuDrawer.svelte`: new and open,
  Reading (Read | Write | Raw | Split in landscape, Full screen, Find, Outline),
  Document with the occasional actions under More, App). The bottom bar and view
  switcher are removed on phones; the pencil in the app bar starts and ends writing.
- Phone full-screen reader: Menu > Full screen hides the app bar and, on
  Android, the system bars (immersive-sticky via `SystemChromePlugin.setImmersive`
  and the narrow `set_immersive` command). A tap on the page toggles a
  translucent overlay (Exit, Find, Outline, Reading text size, progress) that
  auto-hides after four seconds and never moves the layout; Back exits first,
  the reading position is kept, and the bars come back on exit, rotation,
  focus changes and activity recreate. It is never restored after process death.
- Raw (source) view on phones is read-only until the pencil is tapped, has no
  formatting bar, keeps the reading place across Read <-> Raw, and works on
  device: CodeMirror's runtime `<style>` is stamped with the page CSP nonce
  (without it the packaged WebView blocked the stylesheet and Raw could not
  scroll). Soft-wrap, long tokens, emoji, CRLF, search highlighting, font scale
  1.3 and the ink theme were checked on the emulator with a 260 KB stress document.
- Remote images over HTTPS (bundled roots on Android; see ARCHITECTURE.md).
- Launcher icon (adaptive, themed, legacy) and a single Android 12-style splash
  on the theme background; no white flash on dark themes.
- Status/navigation bar icons and window background follow the active theme
  live and on the next cold start.
- Predictive back opt-in; Back and the edge-swipe gesture close the topmost
  overlay first, then leave the app (Outline, Quick Open, Recent, Menu,
  confirmation sheets and Settings all ride the same history guard).
- Reading chrome: the app-bar subtitle is the reading summary ("42% · 3 min
  left · place"), Menu > Outline is a bottom sheet with the current heading
  marked, Quick Open is a full-height sheet (large field, close button, no raw
  paths, rides above the keyboard), Recent has Pinned / Recent groups, stale
  pins, 48px star and remove targets and last-opened times.
- System text size: `fontScale`/`density` config changes are handled in place
  (WebView `textZoom`), so the document and position survive; the app bar grows
  with the text instead of clipping the subtitle.
- Process death: after the OS (or `am kill`) ends the process the last
  document comes back in reading view at the remembered position. Rust keeps the
  `resumeDocument` marker (always a remembered recent or pinned file) and
  re-checks it like a Recent click. An Open with / Share launch wins, closing the
  last document or clearing recents forgets it, and a missing file is never
  restored. Unsaved-edit recovery keeps its own dialog.
- Large documents mount in time slices (128 KiB about 3 s, 1 MiB about 12 s on the
  emulator; 5 MiB is still slow, with 8 s long tasks).

## Done on a phone (Android 14, release APK with a debug key, 2026-12-25)

- My documents: create from a template, type, save, reopen after the app was
  killed, rename, duplicate, delete, restore from Recently deleted.
- Slate files: open from another app, choose a picture with the system picker,
  save it into the file, and see it again after a cold start.
- Editing: the line stays above the keyboard, Bold at the caret keeps the
  keyboard open, a long press gives the system's own text menu.
- Recovery of unsaved edits after the app was killed.
- The share sheet and the print preview open. Nothing was sent or printed.

## Open

- Real-device acceptance beyond the list above: three-button
  navigation, themed icon, sending to real apps, other keyboards, other phones.
- Release signing, AAB output, Play internal testing and the version-code
  policy for Android; keep that evidence separate from desktop release
  evidence.
- 5 MiB documents: progressive content shows quickly but finishing takes more
  than a minute on the emulator and one task blocks for about 8 s.
- Tablets and foldables beyond the two phone layout kinds.
- iOS has no project; the shared code is portable but nothing is built. See
  `docs/STORE-RELEASE.md` for the store work on both platforms.
- User-installed CAs are not trusted by Android remote-image fetches (bundled
  roots only); revisit if a corporate-proxy use case appears.

## Non-goals for Android v1

- Opening other folders of the device as workspaces, desktop menus, drag and drop,
  window-state restoration, the desktop signed updater.
- A second Markdown renderer or source-map implementation.

## Checks

```text
pnpm check && pnpm lint && pnpm check:scripts
node --test scripts/android-versions.test.mjs
pnpm exec node scripts/mobile_portrait_browser.mjs   # also landscape, document, edit
cargo clippy --manifest-path src-tauri/Cargo.toml --lib --target aarch64-linux-android -- -D warnings
pnpm android:build --debug --apk --target x86_64   # from PowerShell, JAVA_HOME + ANDROID_HOME set
```
