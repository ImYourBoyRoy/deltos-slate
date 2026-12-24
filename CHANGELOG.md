# Changelog

All notable changes to Markdown Desktop. Earlier releases (1.0.0 – 1.1.2) are
listed on the [GitHub releases page](https://github.com/ImYourBoyRoy/markdown-desktop/releases).

## 1.2.0 — 2026-12-23

A reader-first release: a calmer reading surface, a Split view that really lines
the two sides up, nine themes, and a phone-native layout for Android.

### Added

- **Linked Split view.** Selecting text in either pane highlights the matching
  text in the other, in its own mirror-selection colour in every theme (with a
  dotted underline, so colour is never the only cue). Clicking a block marks the
  whole matching block. Scrolling either pane scrolls the other to the same
  place, anchored through the source map rather than a scroll ratio. A
  persisted **Link scrolling** setting turns it off.
- **Full-screen reader.** A distraction-free mode with a tap-to-show overlay for
  Find, Outline and reading text size.
- **Nine themes** (System, Paper, Sepia, Mist, Ink, Slate, Black, and
  high-contrast Light and Dark) with automated WCAG 2.2 AA contrast checks, plus
  reading preferences (size, leading, measure, paragraph spacing) and bundled
  Literata and Atkinson Hyperlegible reading faces.
- **Library, quick open, outline sheet, welcome and empty states.**
- **Android support.** A phone-native layout (left-hand menu drawer, one-tap
  Rendered/Raw toggle, read-only Raw view), a Markdown-only file picker, resume
  after the system ends the app, and an immersive full-screen reader. Android
  builds are made locally and are not part of the release workflow yet.

### Changed

- **Faster opening and rendering.** Open and render results now travel as a
  compact binary frame, and large documents mount in time slices so the first
  block appears quickly.
- **Phone view switching.** The bottom Render/Source/Split bar is gone on
  phones; the space goes to the document.
- Release CI actions are updated to their latest versions and stay pinned by
  commit.

### Fixed

- A footnote reference or heading anchor no longer shifts the source spans of
  every later link, which made a selection ending in a link highlight the wrong
  source text.
- Raw view scrolling on Android (CodeMirror styles blocked by the content
  security policy nonce), the reading position lost between Rendered and Raw,
  and a jump to near the end of the document when entering full screen.

### Security

- `ammonia` (the Markdown HTML sanitizer) is updated to 4.2.7, fixing a
  namespace-handling XSS on the `set` tag (RUSTSEC-2026-0716).
- `parse5` is pinned to 8.1.1 for `hast-util-from-html`
  (GHSA-wp8c-jm64-5g84, a denial-of-service in `parse5` 7).
- `es-toolkit` is pinned to 1.54.0 under Mermaid (GHSA-mc5p-3gj7-h877).

### Known limitations

- Very large documents (several MiB) still take a long time to finish mounting
  on slow devices.
- On phones, wrapped nested-list lines in Raw view do not yet use a hanging
  indent.
- Selection by dragging native text handles on a touch screen, TalkBack, and
  Android three-button navigation have not been verified on a real device.
