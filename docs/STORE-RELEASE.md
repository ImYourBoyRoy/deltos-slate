# App store release handoff

What is left before Deltos Slate can go to Google Play and the App Store.
Read `AGENTS.md` first, then `ARCHITECTURE.md` ("Slate and TextPack
bundles", "Phone documents", "Cloud storage", "Mobile file handling") and `mobile_todo.md`.

## Decisions for the owner

- **Name.** "Deltos Slate" was chosen by the owner. A web search found no app
  with that name; that is not a trademark check.
- **Identifier.** Not decided. The app is built as `com.deltos.slate`, but the
  owner does not want that one for the stores; `com.glassprovidence.deltos.slate`
  is the likely choice. It cannot be changed after the first upload. Changing it
  touches `src-tauri/tauri.conf.json`, the Android and Google registration
  (`docs/GOOGLE-DRIVE.md`), the iCloud container in `src-tauri/Info.ios.plist` and
  the JNI names in `background.rs`. `legacy_data.rs` must then also bring over the
  data of `com.deltos.slate`, which desktop version 1.2.0 uses.
- **Repository.** Renamed from `markdown-desktop` to `ImYourBoyRoy/deltos-slate`
  on 2026-12-28. Versions up to 1.2.0 ask the old address for updates, and GitHub
  redirects them. Never create a new `ImYourBoyRoy/markdown-desktop`: that ends
  the redirect, and those versions would stop getting updates.
- **Accounts and keys.** Play Console, Apple Developer Program, the Android
  upload key and the Apple certificates belong to the owner. Never commit them.
- **Google Drive sign-in** needs a registration in the owner's name:
  `docs/GOOGLE-DRIVE.md`. Without it the app is complete but does not offer it.
- **Price, regions, support address, privacy policy URL.** Both stores ask.

## Upgrading from Markdown Desktop

- The Windows setup program copies the old data, then removes the old app. It
  leaves the old app alone when it is running or the copy fails.
- The MSI has a new product, so it installs beside the old one.
- macOS and Android treat the new identifier as a different app. An Android app
  cannot read the old one's private files: save them elsewhere first.
- The Linux packages replace `markdown-desktop`.

## Android

1. `pnpm install --frozen-lockfile`, then `pnpm android:init`.
   `src-tauri/gen/android` is generated and ignored by Git. Lasting changes
   belong in `scripts/android-versions.mjs` or `src-tauri/mobile-android/`.
2. Add release signing through that script: read the keystore path and passwords
   from a local, ignored `keystore.properties` or from CI secrets.
3. Choose a version-code rule. Play rejects a code that was already used.
4. `pnpm android:build --aab`. It copies the Kotlin sources into the generated
   project first; `pnpm tauri android build` alone can package old ones. The
   optimized ARM64 APK was built and run on an Android 14 phone (2026-12-25,
   signed with a debug key). The store bundle (AAB) has not been built.
5. On that phone, opening, editing and saving to the original in Downloads
   worked, also after a restart, for Markdown and TextPack. So did My documents,
   Slate files, choosing a picture, the share sheet and the print preview. Still
   to do on a device: Save to the original with Google Drive, landscape, tablets,
   and `mobile_todo.md` "Open".
6. Upload to internal testing first and read the pre-launch report.
7. Data safety form: see "Privacy facts".
8. **Backups while the app is closed** use WorkManager: no foreground service, no
   exact alarms and no exception from battery saving, so none of those
   declarations apply. Some phone makers still stop background work; the app says
   so at its next start when a backup is a week old.
9. **Local network.** Android 17 blocks devices at home until the person allows
   it. The app asks (`ACCESS_LOCAL_NETWORK`) when someone connects to such a
   server. Written, but not tried on an Android 17 phone.

If Gradle fails on Windows with "Unable to establish loopback connection", set
`JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=<a short, writable folder>`.

## iOS

No iOS project exists and nothing has been compiled or run for iOS. It needs a
Mac with Xcode.

1. `pnpm tauri ios init`, then `pnpm tauri ios dev`.
2. **Document access.** Picked files arrive as security-scoped URLs. Save-back
   (`mobile_files.rs::write_back`) reports "Unavailable" for them today, so the
   private copy is saved and the original is not. Store a security-scoped
   bookmark in place of the Android persistable grant
   (`mobile_intents.rs::persist_access`) and wrap reads and writes in
   start/stop access and `NSFileCoordinator`.
3. **iCloud.** Two ways. Opening a document where it is works through the Files
   picker once step 2 is done. **Backup and sync** to iCloud Drive
   (`src-tauri/src/places/icloud.rs`) uses the app's own folder there: in Xcode
   add the capability **iCloud > iCloud Documents** with the container
   `iCloud.com.deltos.slate`. Type-checked for iPhone, never run. Check above all
   that files not yet downloaded never look deleted.
   Apple lets no app sign in to iCloud Drive on Android or Windows. On a computer,
   choose the iCloud folder under **A folder**.
4. Document types, in-place opening and "My documents" in the Files app are
   declared in `src-tauri/Info.ios.plist`. Written, not built or tried.
5. Share and print return "not available" on iOS (`mobile_library.rs`,
   `platform`): add `UIActivityViewController` and `UIPrintInteractionController`.
   Back gestures, safe areas, Dynamic Type and VoiceOver need a pass
   on a device.
6. Server passwords go to the Keychain (`vault.rs`, `mod ios`). Type-checked, never
   run. There are no backups while the app is closed yet: that needs
   `BGTaskScheduler`, and the text in the app already says "while the app is open".
7. Add a privacy manifest, signing, screenshots and TestFlight.

**Building without a Mac here.** `docs/remote-build/tauri-ios-vm.toml` is a
proposed task for the build server that makes an unsigned iPhone *simulator* app.
It is not installed there and has never run. A real iPhone needs an Apple
Developer account.

## Privacy facts

- No account, analytics, advertising or tracking code.
- Documents stay on the device or in the place the user picked. If the phone's own
  backup is on, Android copies "My documents" (nothing else) into it.
- Network use: images that a document references online, the "include online
  images" export option, the signed updater on desktop only, a Google document
  whose shared link the user pastes, and the servers the user sets up under
  **Backup and sync**. Documents go to those servers and to nobody else.
- Server passwords and keys are kept in the system's password store (on Android,
  encrypted with a key from the Android Keystore), are left out of the phone's
  backup, and are not offered to autofill services.
- Google Drive (when built with it): Google's own sign-in, the permission
  `drive.file`, and the account's email address, which is shown in the list of
  places and kept on the device only. Documents go straight to Google.
- iCloud Drive on an iPhone uses the account of the device; the app sees nothing
  of it. Other cloud folders are found on disk or through the system picker.
- Backups set to automatic also run while the app is closed on Android.

## Possible later work

- Opening documents straight from Google Drive without the system picker. That
  needs a permission for all files, which Google reviews at the owner's cost.
- Google sign-in and background backups on the iPhone.
