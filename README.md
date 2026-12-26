# <img src="./src-tauri/icons/icon.png" alt="" width="40" /> Deltos Slate

*Formerly Markdown Desktop.*

A calm place to read, write and keep your documents. They stay ordinary files on your own devices.

<p align="center">
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ImYourBoyRoy/markdown-desktop/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/releases/latest"><img alt="Latest GitHub release" src="https://img.shields.io/github/v/release/ImYourBoyRoy/markdown-desktop?color=b7833f&style=flat-square" /></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6b6158?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/releases"><img alt="Windows x64 and ARM64" src="https://img.shields.io/badge/Windows-x64%20%2B%20ARM64-5f6f64?style=flat-square" /></a>
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/releases"><img alt="macOS Intel and Apple Silicon" src="https://img.shields.io/badge/macOS-Intel%20%2B%20Apple%20Silicon-5f6f64?style=flat-square" /></a>
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/releases"><img alt="Linux x64 and ARM64" src="https://img.shields.io/badge/Linux-x64%20%2B%20ARM64-5f6f64?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/releases/latest">Download</a>
  ·
  <a href="./DOCS.md">Guide</a>
  ·
  <a href="https://github.com/ImYourBoyRoy/markdown-desktop/issues">Issues</a>
  ·
  <a href="./LICENSE">MIT license</a>
</p>

Open a Markdown file and read it as a finished page. Choose **Write** and type on that same page. The file stays plain Markdown, and nothing you did not touch changes.

<p align="center">
  <img src="./docs/media/writing-dark.webp" alt="Writing a travel plan in Deltos Slate, dark theme: tick boxes, a table, a tip and a diagram on one page" width="1440" height="900" />
</p>

## What you get

- **One page to write on.** Lists continue, tables are typed in place, boxes tick, and diagrams, formulas and pictures show as you go. Type `/` to insert anything.
- **Documents that save themselves**, with earlier versions kept on this device for 30 days.
- **A library for thousands of documents**: folders, groups, tags, search in names and text, and moving or deleting many at once.
- **Backup and sync to storage you own**: a disk, a NAS or Windows share (Samba), Nextcloud and other WebDAV storage, SFTP, FTPS or FTP, also over Tailscale.
- **Slate documents (`.slate`)**: one file with the text and its images. It is a standard [TextBundle](https://textbundle.org) inside, so other apps can read it.
- **Word, Excel, PowerPoint, OpenDocument, CSV, web pages and shared Google files** open as clean pages, ready to save as Slate or Markdown.
- **Everything GitHub shows**: tables, task lists, callouts, footnotes, math, Mermaid, maps, 3D drawings and emoji, all drawn offline.
- **One search** (`Ctrl+K`) for documents, the text in them, and commands.
- **Nine themes**, including high contrast, with your choice of typeface, size and spacing.

The [guide](./DOCS.md) explains each of these, with all keyboard shortcuts.

## A look around

**The library.** Groups and tags collect documents without moving them.

<p align="center">
  <img src="./docs/media/library-dark.webp" alt="The library in the dark theme: folders, groups and tags on the left, a list of documents on the right" width="1440" height="900" />
</p>

**Split.** The page and its Markdown stay together. Select on one side and it is marked on the other.

<p align="center">
  <img src="./docs/media/split-light.webp" alt="Split view in the light theme: the finished page on the left and its Markdown on the right" width="1440" height="900" />
</p>

**Your own storage.** Back up, or keep several devices in sync. Nothing goes through us.

<p align="center">
  <img src="./docs/media/backup-light.webp" alt="Backup and sync in Settings: a home NAS that is backed up and a server that is kept in sync" width="480" height="639" />
</p>

**Light and dark.**

<table>
  <tr>
    <td><img src="./docs/media/light-theme.webp" alt="Home screen with recent documents in the light theme" width="720" height="450" /></td>
    <td><img src="./docs/media/dark-theme.webp" alt="Home screen with recent documents in the dark theme" width="720" height="450" /></td>
  </tr>
</table>

**On a phone.** The Android app is being prepared for Google Play and has no download here yet. It runs on Android 14 today when built from source. An iPhone version is planned.

<p align="center">
  <img src="./docs/media/phone.webp" alt="Deltos Slate on a phone: the home screen, a document and the library" width="720" height="484" />
</p>

## Why the editing feels safe

The page you write on is an editor over the Markdown text itself, drawn to look finished. Nothing is converted back from HTML, so markers, links, line endings and formatting you did not touch stay exactly as they were. Saving is atomic and keeps the file's encoding. If another app changed the file meanwhile, you choose which version to go on with, and the other is kept.

## Markdown, diagrams, and compatibility

The default `github` profile favors Markdown that travels well: relative asset paths, GFM tables, documented marks, footnotes, dollar-delimited math, and GitHub alert syntax. `commonmarkStrict` and `extended` profiles make the compatibility tradeoff explicit. GitHub-oriented Issues remain advisory; they do not change rendering, editing, or save behavior.

Mermaid fences work in the GitHub profile. Graphviz/DOT is an explicit Extended-profile local preview and is marked non-portable in the GitHub and CommonMark profiles. Mermaid and Graphviz runtimes are lazy-loaded instead of being placed in the startup JavaScript graph, but both are shipped locally inside the application so diagrams work offline and do not depend on a network request. The production build enforces explicit renderer entry, total, and largest-chunk budgets; `pnpm audit:renderers` reports the same gate without rebuilding. Mermaid 12 uses native SVG text for readable, sanitized diagrams; the macOS bundle therefore requires macOS 14.4 or newer. See the [Mermaid configuration](https://mermaid.js.org/config/configuration) and [flowchart](https://mermaid.js.org/syntax/flowchart.html) documentation for the upstream syntax.

Video support covers document-relative files, direct HTTPS video files, and validated provider links; autoplay is never generated. Local videos up to 2 GiB use opaque native grants and reads capped at 8 MiB per range; the platform WebView must support the file's codec and range requests. Direct remote video remains capped at 32 MiB. Provider embeds use HTTPS-only allowlisted origins and remain network-dependent. Remote media follows the remote-image setting and stays inert until allowed and near the viewport. **Refresh preview** retries assets and rendering; preview dialogs also offer **Reload preview**.

Rendered Markdown, local assets, and remote assets are sanitized and constrained by the native Rust host. GitHub README size and repository-object guidance appears as a calm advisory with links to [README limits](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes), [repository limits](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits), and [large files](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github).

## Download

Installers and portable builds are available on the [Releases](https://github.com/ImYourBoyRoy/markdown-desktop/releases) page. The release workflow targets six platform families:

| Platform | Installer | Other packages |
| --- | --- | --- |
| Windows x64 | `Deltos-Slate-<version>-Windows-x64-setup.exe` | `.msi`, `-Portable.exe` |
| Windows ARM64 | `Deltos-Slate-<version>-Windows-ARM64-setup.exe` | `.msi`, `-Portable.exe` |
| macOS Apple Silicon | `...-macOS-Apple-Silicon.dmg` | `.app.tar.gz` |
| macOS Intel | `...-macOS-Intel.dmg` | `.app.tar.gz` |
| Linux x64 | `...-Linux-x64.AppImage` | `.deb`, `.rpm` |
| Linux ARM64 | `...-Linux-ARM64.AppImage` | `.deb`, `.rpm` |

The current macOS packages are intentionally unsigned because Apple Developer signing and notarization are not configured. Verify trusted release assets before opening them; macOS may show an unidentified-developer warning. Signed updater metadata is verified by the release workflow.

## Install

**Coming from Markdown Desktop?** The app copies your settings, recent files and recovery copies at its first start. The Windows `-setup.exe` also removes the old app. The `.msi` and the macOS version install beside it, and you can remove the old one yourself.

### Windows

Run the x64 or ARM64 `-setup.exe` that matches your device, or use the matching `.msi`. The NSIS installer includes the WebView2 bootstrapper when needed. The portable executable runs without an installation or Start menu entry.

### macOS

Open the matching `.dmg` and drag **Deltos Slate** into Applications. For the current unsigned packages, verify the release asset first, then use Finder’s context menu → **Open** if macOS shows an unidentified-developer warning.

### Linux

```bash
chmod +x ./Deltos-Slate-*-Linux-x64.AppImage
./Deltos-Slate-*-Linux-x64.AppImage
```

Use the matching `Linux-ARM64` name on ARM64. To install a package instead:

```bash
sudo apt install ./Deltos-Slate-*-Linux-x64.deb
# or
sudo dnf install ./Deltos-Slate-*-Linux-x64.rpm
```

Tauri’s [platform prerequisites](https://v2.tauri.app/start/prerequisites/) apply. Windows uses WebView2 and Linux uses WebKitGTK; the release matrix exercises those native dependencies.

## Uninstall

Uninstall through Windows Settings, macOS Applications/Finder, or your Linux package manager. Your Markdown files are never deleted. Application settings, recovery data, search indexes, logs, and WebView caches live separately from the documents and can be removed when you want a clean reset.

## Development

Requires Node.js 26 or newer (`.node-version` selects 26 for version managers), pnpm 12.3.4 or newer, Rust stable meeting the manifest minimum, and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install --frozen-lockfile
pnpm tauri dev
```

Run the focused checks that match the work you are changing:

```bash
pnpm check:toolchains
pnpm check
pnpm test
pnpm build
pnpm audit:renderers
pnpm smoke:visual
pnpm smoke:writing
pnpm smoke:split
pnpm smoke:media-privacy
pnpm smoke:lifecycle
pnpm smoke:renderers
pnpm smoke:fidelity
pnpm smoke:packaged -- --require-binary
pnpm wcagate:verify
pnpm architecture:check
pnpm lint:scripts
pnpm test:scripts
pnpm verify:dependencies
pnpm tauri build
```

`pnpm docs:media` takes the pictures for this page and the guide again. For the Android app, see [docs/STORE-RELEASE.md](./docs/STORE-RELEASE.md). Results of past releases are in [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md).

`pnpm full:upgrade` refreshes dependencies, including WCAGate (declared with the
unpinned `github:` specifier, so the lockfile records the resolved upstream
commit and frozen installs reproduce it), and reruns the accessibility gate
before the rest of the release checks.

`pnpm smoke:writing` types, presses Enter, pastes and saves on the writing page with the real renderer, in headless Chromium. `pnpm smoke:split` renders real Rust frames and checks Split view's two-way selection mirror and linked scrolling with real mouse input. `pnpm smoke:media-privacy` checks actual browser request behavior; `pnpm smoke:lifecycle` exercises the real application UI with simulated IPC. `pnpm smoke:fidelity` checks callouts, tables, math and diagrams under the packaged content policy; `pnpm wcagate:verify` starts its own local server and runs WCAGate doctor and the accessibility gate over welcome, settings, documents, editing, recovery, and shutdown. `pnpm smoke:packaged` (which fails when the staged binary is missing; `--allow-missing` skips) launches the built desktop binary for synthetic rendered/source editing, offline Mermaid SVG loading, undo/redo, Save/reload, Find, selection, composition, pointer dragging, split-mode latency, and native video decoding/seek. These checks do not replace physical keyboard, pointer, IME, screen-reader, compositor, or target-OS acceptance.

The CI and release workflows also run the packaged interaction acceptance against
the staged Windows x64 binary before native artifacts are accepted or uploaded.
The other platform lanes retain native artifact and branding smoke coverage; they
do not claim Windows WebView interaction coverage.
Before publication the release workflow verifies the draft's assets and `latest.json`; after publication it fetches the published `latest.json`, requires it to match the verified draft, downloads each updater artifact and verifies its minisign signature against the updater public key (`scripts/verify-release-manifest.mjs`), then attests build provenance. Release builds and publication also depend on the reusable CI quality/security
and six-platform native checks at the release source commit. Publishing an
existing draft requires selecting that draft's exact tag commit.

`pnpm build:app` stages unsigned portable and installable outputs under `Apps/`. Signed release builds use `pnpm build:release` with `TAURI_SIGNING_PRIVATE_KEY` or `TAURI_SIGNING_PRIVATE_KEY_PATH`.

## Privacy and updates

Documents stay on your devices and on the backup storage you choose. There is no account, and the app makes no calls to any AI provider. Markdown rendering is sanitized, and filesystem and remote-asset access are restricted in the Rust host. Remote video files and provider embeds only contact their declared origin when the user has remote assets enabled and the rendered object is requested.

**Help → Check for Updates** checks a signed update manifest from GitHub Releases. Updates are never downloaded or installed until you confirm. A failed download or install remains retryable, and the signing private key is not stored in this repository. Remaining upstream Linux dependency advisories are documented in [SECURITY.md](./SECURITY.md).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the contributor workflow; it points back to the Development section above and to `AGENTS.md` for the required verification gates.

## About and support

The in-app About dialog links to the [GitHub repository](https://github.com/ImYourBoyRoy/markdown-desktop) and [Roy Dawson IV](https://imyourboyroy.com). If Deltos Slate is useful to you, the dialog also includes an optional [Venmo support link](https://account.venmo.com/itsyourboyroy); it is a secondary, non-blocking action.

## Documentation

- [DOCS.md](./DOCS.md) — the guide for people who use the app.
- [CHANGELOG.md](./CHANGELOG.md) — what changed in each version.
- [docs/THEMES.md](./docs/THEMES.md) — themes and reading preferences.
- [docs/GOOGLE-DRIVE.md](./docs/GOOGLE-DRIVE.md) and [docs/STORE-RELEASE.md](./docs/STORE-RELEASE.md) — Google sign-in and app store releases, for builders.
- [ARCHITECTURE.md](./ARCHITECTURE.md) — ownership, data flow, revision identity, selection mapping, and performance boundaries.
- [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) — the durable local implementation and release-readiness checkpoint.
- [docs/PHASE-0-PERFORMANCE.md](./docs/PHASE-0-PERFORMANCE.md) and [docs/PHASE-1-PERFORMANCE.md](./docs/PHASE-1-PERFORMANCE.md) — repeatable performance baselines and packaged-WebView boundaries.
- [SECURITY.md](./SECURITY.md) — security boundaries and remaining upstream advisories.

## License

MIT. See [LICENSE](./LICENSE).
