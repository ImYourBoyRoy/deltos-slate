# Changelog

All notable changes to Deltos Slate. Earlier releases (1.0.0 – 1.1.2) are
listed on the [GitHub releases page](https://github.com/ImYourBoyRoy/deltos-slate/releases).

## Unreleased

### Security

- Linux: `zbus` 5.19.1 fixes RUSTSEC-2026-0724. Another program on the same
  computer could cut the app off from desktop services such as the keyring.
- Linux: `zbus` 5.19.2 and `zvariant` 5.15.2 fix RUSTSEC-2026-0740 and
  RUSTSEC-2026-0741. Untrusted D-Bus data could use up memory, cut the app off
  from desktop services or make it crash.

### Changed

- The repository is now `ImYourBoyRoy/deltos-slate`. Old links keep working.
- Rust libraries are updated to their latest compatible versions, including the
  Markdown parser (`comrak` 1.5.0).
- Typing in split view is faster in long documents: an edit no longer lays out
  the parts of the page that are off screen.
- Large documents open with less work on computers whose clock is slow to read.

## 1.2.0 — 2026-12-25

**Markdown Desktop is now Deltos Slate.** The first start copies your settings,
recent files and recovery copies from the old app. The Windows setup program
then removes the old one. The MSI, macOS and Android versions install beside it,
and you can remove the old app yourself.

### Added

- **The library.** Every document of a folder in one list, made for thousands of
  them: folders, groups and tags on the left, search by name and by text, and
  sorting by date, name or size. Select many and move, group or delete them in
  one go, or drag them. Links between documents follow. Ctrl+Shift+L opens it.
- **Backup and sync to storage you own** (**Settings > Backup and sync**). Use a
  disk, a network drive or your cloud folder on a computer, and shared folders of a
  NAS or Windows computer (Samba), Nextcloud or other WebDAV storage, SFTP, FTPS or
  FTP on a computer and on the phone, also over Tailscale. **Back up**
  copies your documents there, never deletes any, and keeps replaced versions for
  30 days. **Keep in sync** goes both ways: if a document changed in two places you
  keep both, deleted ones go to the trash, and many deletions at once need your OK.
  It runs a few minutes after changes while the app is open, and on Android also
  while it is closed. **Restore** brings everything back into a new folder. If a
  backup needs you or has not worked for a week, the app says so when it starts.
- **Google Drive with your own account**, in builds registered with Google. The app
  sees only the files it puts there.
- **Open Word, Excel, PowerPoint, OpenDocument, CSV and web pages.** Open or drop
  one to see it as a clean page. Save it as Slate or Markdown with its pictures, or
  just read it. A note says what could not be carried over. The original file is
  not changed.
- **Google Docs, Sheets and Slides.** On Android, pick one from Drive. On a computer,
  open its file in your Google Drive folder. This works without signing in for files
  shared with "Anyone with the link".
- **Groups.** Collect documents from any folder without moving them. They are
  kept in a small file (`.deltos/groups.json`) next to your documents.
- **Tags.** `#words` in the text and `tags:` in the front matter.
- **Quick note** (Ctrl+Shift+M). An empty page at once, kept in **Notes** and named
  after its first line. With no folder open, it goes to **Deltos Slate** in your
  Documents folder.
- **An opening animation**, played while the app loads. Any tap or key skips it,
  and **Settings > Opening animation** switches it off.
- **A landscape layout for phones.** The controls are a slim rail at the side, so
  the page gets the full height. Lock the screen upright or sideways from the
  rail, the menu or Settings.
- **One page to write on.** **Write** is a single, continuous page instead of a
  box per paragraph. Press Enter and keep going, select across paragraphs, tick
  boxes, type in tables, and see diagrams, formulas and pictures in place. The
  file stays plain Markdown and nothing you did not touch is changed.
- **Tables fill like lists.** Enter goes on (to the next cell on a phone, down on
  a computer), adds a row at the end, and ends the table from an empty row.
- **Documents save themselves** shortly after you stop typing. Switch it off
  under **Settings > Save automatically**.
- **Earlier versions.** A copy is kept every few minutes for 30 days on this
  device. Look at one and bring it back from the document menu.
- **A home screen with your documents**: title, first words, folder and time.
- **One search** (Ctrl+K) for documents, the text inside them and commands.
- **Word suggestions** from your own document, `/` to insert things, and `:`
  for emoji, now on the page too.
- **Slate documents (`.slate`).** The app's own format: one file with the
  Markdown and its images, which the system opens in Deltos Slate. Inside it is
  a standard TextBundle, so renaming it to `.textpack` opens it in other apps.
- **Your default document type.** New documents are saved as Slate or as plain
  Markdown (**Settings > Save new documents as**), and take their name from
  their title.
- **My documents on the phone.** Create, search, rename, move and duplicate
  documents in folders kept on the device. Deleted ones wait in **Recently
  deleted**. **Keep in My documents** adds a copy of any opened file.
- **New document on the phone is one tap.** It opens with the caret in the page,
  saves itself, and takes its title as its name.
- **Your phone's backup includes My documents.** If Android backup is on, they
  come along to a new phone.
- **Share and print on the phone.** Send a document to another app as Slate, a
  web page or Markdown text, or print it or save it as a PDF.
- **Choose a picture.** **Insert image** opens the picture picker and copies the
  file next to the document, or into it for Slate.
- **Discard all** in the recovery dialog, when several documents have unsaved
  copies.
- **Restore** puts a deleted document on the phone back in My documents.

- **One file with its images.** Open, edit and save TextPack bundles
  (`.textpack`), the open TextBundle format: a zip archive that holds the
  Markdown and its images. **Export for Offline Use** turns any document into a
  TextPack or into a single web page with images, diagrams and math included.
  Online images can be downloaded into it, and anything left out is listed.
- **File management.** Create, rename, move, duplicate, pin, reveal and trash
  documents and folders from the workspace tree, by right-click, **F2**,
  **Delete** or the menu key. Links in other documents follow a move. Nothing
  is overwritten, and deleting always means the system trash.
- **Cloud folders.** **Open from Cloud Storage** finds the folders that Google
  Drive, iCloud, OneDrive, Dropbox, Box and others sync to this computer.
  Files that are only online are not downloaded by indexing or searching.
- **Android: Save updates the original**, on the device or in a cloud app such
  as Google Drive. If the original changed somewhere else it is left alone and
  you are told. Opening a document again picks up a newer original.
- **Templates** for READMEs, meeting notes, decision records, project briefs,
  how-to guides, changelogs, bug reports and more.
- **More of GitHub's Markdown:** emoji shortcodes with completion while typing,
  front matter shown as a table, syntax highlighting, GeoJSON, TopoJSON and STL
  drawings, and `<picture>` images that follow the light or dark theme.

### Changed

- One switch, **Read | Write | Raw | Split**, replaces the edit button, the
  view tabs and the source drawer.
- **System** now follows your device with Mist by day and Slate at night.
- When two apps change the same document, whichever version you choose, the
  other is kept under **Earlier versions**.
- Messages, menus and the status bar use everyday words.
- Tablets get full-size buttons and use the whole width when held upright.
- The block handles for dragging and deleting single paragraphs are gone. Move
  and delete are in the **More** menu, and Alt+Up and Alt+Down move a line.
- Heading links use GitHub's exact rules, including repeated headings,
  underscores and punctuation.

### Fixed

- **Selecting up to a link.** Marking text that ends at a link in Split shows the
  whole link on the Markdown side, not only the link or half of it.
- On a phone, a screen reader says the names of the library's Move, Group and
  Delete buttons.
- **Split matches words with underscores.** Selecting part of `my_file_name` marks
  that part on the other side, not the whole paragraph.
- Amounts such as `\$5 or \$6` are shown as text, not as a formula.
- **Split opens where you were.** Going from Read, Write or Raw to Split no
  longer jumps back to the start of the document.
- **Phone on its side.** With the keyboard open, the `/` list stands beside your
  text instead of over it, and search shows whole results.
- Text typed after pressing Enter was lost in the old editor.
- A new document did not have the caret in it.
- Pasting formatted text or a picture now keeps the formatting and the picture,
  and typing on does not replace what was just pasted.
- Inserting an image, table, code block or link with only the caret in a
  paragraph no longer replaces that paragraph. Blocks go after it and links go
  at the caret.
- Bold, italic and the other text formats apply to the word at the caret when
  nothing is selected, not to the whole paragraph. A line that starts and ends
  with bold words no longer counts as bold, which could break its markers.
- The tick that ends editing on a phone saves a document in My documents.
- Ticking a task, or editing another paragraph, right after typing somewhere
  else is no longer refused.
- Recovery shows a Slate document by its own name.
- Opening the document that is already on screen no longer leaves the loading
  card over it for up to 30 seconds.
- After a text format, the caret stays put and the phone's keyboard stays open.
- On a phone, the keyboard no longer covers the line being edited or pushes the
  app bar off the screen, and ticking a task does not open it.
- On Android, a long press on text gives the system's select, copy and paste
  instead of the app's own menu.
- Recent documents follow a rename, move or delete on the phone.
- Task lists show their checkboxes on the desktop, in exports and in print.
  They were removed with other form controls, so only phones drew them, and
  ticking a task while editing works again on both.
- Printing covers the whole document, on white paper, with every diagram and
  image. It used to print one screen of the app.
- On a phone, closing one sheet and quickly opening another could make Back
  leave the page. Focusing something near a closed drawer could slide the app
  sideways.
- Installed builds draw Mermaid diagrams in the theme's colours instead of as
  black boxes, and Graphviz diagrams draw at all. The app's content policy had
  blocked both.
- GitHub callouts (`> [!NOTE]` and the other four) have their colours and icons.
- Math appears once, in its proper typeface, instead of twice.
- Table columns keep the alignment the Markdown asks for. On a phone, a shaded
  edge shows that a table has more columns that way.
- Windows and Android use Tauri's fast channel between the page and the native
  side. The content policy had forced a slower fallback.
- Writing opens at once in very large documents (1 MB: from 7.6 s to 0.5 s on
  the test computer).
- Typing in Split view repeats less work: position tables for a revision are
  built once instead of several times per keystroke.
- Small diagrams are no longer stretched to the full width of the page.

### Reading, themes and Split

A calmer reading surface, a Split view that really lines the two sides up, nine
themes, and a phone-native layout for Android.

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

#### Changed

- **Faster opening and rendering.** Open and render results now travel as a
  compact binary frame, and large documents mount in time slices so the first
  block appears quickly.
- **Phone view switching.** The bottom Render/Source/Split bar is gone on
  phones; the space goes to the document.
- Release CI actions are updated to their latest versions and stay pinned by
  commit.

#### Fixed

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
