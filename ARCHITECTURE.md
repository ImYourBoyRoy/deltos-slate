# Deltos Slate architecture

This document is the durable architecture reference for Deltos Slate. It
describes stable ownership and data-flow boundaries; the source code, tests,
`README.md`, and `AGENTS.md` remain authoritative when this document is stale.
Operational commands and release rules belong in `AGENTS.md` and `README.md`.

## System shape

Deltos Slate is a viewer-first Tauri application with a Svelte webview and
a Rust native core. The webview owns presentation state and user interaction;
Rust owns filesystem, security, decoding, rendering, persistence, and native
integration. The source Markdown string is the only editable document
authority.

```text
User input
   |
   +--> Rendered view / CodeMirror source editor
   |          |
   |          +--> source-range patch or selection transaction
   |                       |
   |                       v
   |                App shell tab state
   |                       |
   |          latest-only render controller
   |                       |
   |                       v
   +--> Tauri IPC --> Rust store / markdown / security domains
                              |
                              +--> decoded source, sanitized HTML,
                                   source map, diagnostics, metadata
```

The application shell remains mounted while document, workspace, and
intelligence surfaces own their scroll regions. Expensive editor and renderer
features are progressively loaded.

## Frontend ownership

### Persistence, media, and workspace lifecycle

`document-recovery-controller.ts` owns per-document serialized writes/clears
and a 750 ms first-change timer. Continuous input does not postpone protection
indefinitely. The shell drains pending saves, Save As operations, and recovery
before native shutdown approval; failures retain the live document. Confirmed
updater installation freezes editing and drains recovery before permitting its
installer/relaunch exit. Rust performs persistence, inspection, recovery, and
search work on workers. Recovery source retains its saved disk baseline.

`inert-media-html.ts` removes resource-bearing attributes before any preview
HTML is parsed or mounted. Only the active allowed enhancement may restore
them. `media-asset-cache.ts` coalesces requests, limits concurrency to four,
and bounds reuse to 16 entries / 8 MiB. History has a 128 MiB aggregate budget;
rendered snapshot retention counts source/maps/HTML with 32 MiB per-tab and
64 MiB global budgets. The editor ribbon remains lazy-loaded.

`media_stream.rs` owns opaque, document-scoped local video grants and rechecks
canonical containment on every GET/HEAD/range request. File size is capped at
2 GiB and individual range reads at 8 MiB. Grants are revoked on close; no
generic filesystem or HTTP API is exposed. Direct remote video remains a
bounded validated download. `reference_validation.rs` proves shared-definition
edits with Comrak before the frontend patches source.

The active workspace has one recursive native watcher and one coalesced index
worker. Closed-file changes refresh FTS, the visible tree, and indexed link
edges. Search uses source snippets and matching-line navigation. Backlinks are
resolved Markdown links in the workspace index, queried through opaque IDs.
Local link, image, video, lint, and backlink paths share one percent-decoding
and canonical authorization boundary in `asset_ops.rs`.

### `src/App.svelte`

`App.svelte` is the stateful application orchestrator. It owns:

- the open-tab collection and active tab;
- view mode, editing, drawers, sidebars, dialogs, menus, and status feedback;
- the authoritative in-memory source for each open document;
- selection, hover, Find, conflict, recovery, and history state;
- application event registration and user-facing command wiring.

It must not become a second renderer, source serializer, or native filesystem
boundary. Remaining extraction from this file must use explicit callbacks or
pure transitions so tab identity, source revisions, and async result guards do
not acquire a second owner.

### Focused components

The components under `src/components/` render focused surfaces and emit
intent. In particular:

- `DocumentSurface.svelte` composes the rendered pane and source drawer.
- `MarkdownView.svelte` owns rendered DOM enhancement, visual editing, and
  shared interaction lifecycle for the current rendered revision. Its mapped
  block grip/delete/drag lifecycle is delegated to
  `markdown-view-block-controls.ts` through explicit source-authoritative
  callbacks.
- `MediaPreview.svelte` owns the display-only image/video/provider-embed/diagram
  lightbox, including focus, close, and bounded zoom behavior; it never edits
  source.
- `ReaderFullscreenBar.svelte` owns the renderer-focus controls and independent
  Files/Inspect sidebar toggles while `App.svelte` retains view-state authority.
- `MarkdownEditor.svelte` owns the lazy CodeMirror adapter and converts its
  line-ending coordinates at the editor boundary. Its source-selection bridge
  consumes only revision-current issue ranges; safe fix actions
  call back into the shell's source transaction rather than mutating CodeMirror
  as a second document authority.
- `WorkspaceSidebar.svelte`, `InspectorSidebar.svelte`, `DocumentTabs.svelte`,
  `AppToolbar.svelte`, and the modal/menu components own their local surface
  markup and accessibility behavior, not document authority.
- `EditorRibbon.svelte` renders one slim toolbar row on desktop: grouped icon
  buttons (history, text style, heading/lists/quote, link/image/table) scroll
  independently on narrow windows while a "More" popover holds the remaining
  commands (text, insert, layout, contextual block options, review) and Save
  and Done stay in a fixed action rail. Read mode shows no ribbon; phones use
  the bottom-sheet variant.
- Desktop chrome shares small primitives rather than per-surface markup:
  `Toast.svelte` shows newsworthy status messages (selected by
  `src/lib/status-message.ts`; the status bar remains the single live region,
  and phones keep their own snackbar), `EmptyState.svelte` is the one empty and
  error state, `HomeScreen.svelte` shows recent documents when none is open, and
  `DialogHeader.svelte` plus the `.dlg` classes in `dialog.css` give every
  confirmation, information, and insert dialog the same title, body, and
  action layout (the safe action is primary and focused; a destructive choice
  is an outlined danger button). Foundation scales (type, 4px spacing, motion,
  radius, elevation) live in `chrome.css`; colours stay in the theme tokens.
- The desktop window keeps the native title bar: a custom or Mica-style title
  bar needs a transparent window, hand-built drag regions and caption buttons,
  and per-platform behaviour, which costs accessibility and snap-layout
  fidelity for little visible gain in a reading-first app.
  The title text still follows the document: `src/lib/window-title.ts` builds
  "Document title — Deltos Slate" (a leading bullet while unsaved) and
  `setWindowTitle` in `ipc.ts` applies it through the one added capability,
  `core:window:allow-set-title` (desktop capability file only).
- Documents open in the rendered reader on every layout. Settings → "Open
  documents in" (`openIn`, native key validated in `settings.rs`) can choose the
  editing view, which only a regular (desktop-sized) layout honours; Ctrl/Cmd+E
  and the toolbar button toggle editing at any time.
- Dragging files onto the window is native-owned (`src-tauri/src/drag_open.rs`).
  While a drag is over the window the webview receives only a path-free
  `drag-state` (counts of Markdown files, folders, images, unsupported files)
  and shows `DropOverlay.svelte`. On the drop, Rust issues the same one-use,
  expiring `document`/`workspace` grants as the picker and a second instance
  and emits them as `drop-open`; the webview opens them through the normal
  grant commands. Image files keep the `asset-drop` flow. Only Markdown
  extensions open (`.txt` is not a supported document type); at most ten files
  and one folder per drop, with the rest reported.

### Frontend contracts and controllers

Pure helpers and narrowly scoped controllers live under `src/lib/`:

- `app-shell.ts` contains shared tab, shell, conflict, and request contracts.
- `document-tab-revision.ts` contains source/render revision transitions.
- `selection-bridge.ts` projects selections only through the exact current
  source-map revision and preserves cross-block rendered drags.
- `source-selection-index.ts` provides indexed source-map overlap lookup.
- `rendered-snapshot-cache.ts` bounds already-produced render reuse for
  undo/redo and tab restoration; it never invokes a renderer.
- `render-controller.ts` owns render generations, latest-only coalescing,
  debounce timers, stale-result rejection, snapshot publication, and recovery
  scheduling. It updates shell state only through callbacks.
- `split-scroll-link.ts` links Split view's two scrollers through the source map
  (see "Split view" below); it replaces the old selection-only line/marker nudge.
- `source-map.ts`, `line-ending-coords.ts`, `source-patch.ts` keep source coordinates, UTF-8/UTF-16 conversion, and
  bounded edits explicit and testable.
- **Writing.** Write, Raw and the source half of Split are one CodeMirror editor
  over the Markdown source. `live-preview.ts` decorates that source so it looks
  like the finished page: marks are hidden away from the caret, and tables
  (`live-table.ts`), diagrams, formulas and images (`LiveFragment.svelte`) are
  widgets. Nothing is read back from rendered HTML, so text the user did not
  touch cannot change. `live-keys.ts` owns Enter, Tab and lists;
  `live-suggest.ts` owns suggestions.
- **Saving.** `autosave.ts` saves after a pause in typing and before closing or
  switching away. A failed or conflicting save holds that document until the
  user chooses. `store_history.rs` keeps earlier versions; both sides of a
  conflict and the text before a restore are kept there.
- `visual-editor-contract.ts` is the shared capability vocabulary for property
  editing, movement, deletion, and source reveal from the rendered page.
- `image-editor.ts`, `link-editor.ts`, and `reference-editor.ts` own the safe
  property editors for direct inline objects, shared reference definitions,
  and constrained raw-HTML opening tags. Reference edits patch only the
  occurrence and its resolved definition; raw HTML edits touch only whitelisted
  `href`/`title` attributes and never serialize the nested body. Ordinary
  Markdown remains ordinary Markdown; explicit image sizing/alignment is
  represented as visible safe `<img>` attributes in profiles that support HTML
  extensions. Reference-image layout remains source-assisted because converting
  a shared definition to HTML would detach every other occurrence.
- `document-loading.ts` and `DocumentLoading.svelte` own the explicit opening
  and preview-mount phases for document navigation. The shell yields to a
  compositor frame before committing a large WebView tree, keeps the loading
  surface over the document pane while the first mapped revision mounts, and
  never presents a fabricated completion percentage.
- `large-document-mount.ts` owns the bounded WebView mount for large sanitized
  HTML revisions. It splits only trusted top-level fragments, appends bounded
  batches with compositor yields, aborts superseded revisions, and attaches
  the source map once after the complete fragment order is present. It does
  not create a second Markdown model or map each chunk independently.
- `source-completions.ts` is the bounded CodeMirror completion authority for
  recognizable Markdown contexts. It reuses the slash registry and accepts
  only the workspace-relative Markdown paths already exposed by the authorized
  workspace tree; it never scans arbitrary filesystem paths from the webview.
  Explicit empty-line snippets and Extended-profile HTML attributes are static,
  local options and do not invoke a language service.
- `document-diagnostics.ts` performs small local structural/accessibility checks
  during idle time and merges them with native filesystem/reference lint without
  replacing Rust's path/security authority. Diagnostics carry source offsets and
  current map IDs when the rendered revision is current; only fixes carrying the
  matching source hash can enter the shared source history.
- `spellcheck.ts` owns the local WebView spell-check preference and attributes.
  Source editing and the focused rendered prose block receive the platform
  dictionary hint; visual code surfaces explicitly opt out. No document text
  is sent to a provider by this layer.
- `project-links.ts` is the explicit HTTPS allowlist for About, author, and
  optional Venmo support actions; user-facing external actions do not accept
  arbitrary URLs from document content.
- `markdown-view-rich-content.ts` owns the lazy Mermaid/Graphviz/math pipeline
  and generation-guarded replacement refresh after asynchronous output.
- `media.ts` owns source-preserving local/direct/provider media insertion and
  strict provider URL normalization. `MarkdownView.svelte` resolves media near
  the viewport, delays the loading affordance to avoid flicker, and opens
  display-only previews without changing Markdown. Raw video/source and
  provider iframe objects remain mapped to exact source spans, including
  standard `<source>` children.
- `markdown-view-block-controls.ts` owns the non-contenteditable block-control
  layer: grip placement, pointer capture, lifted drag preview, vertical
  before/after target feedback, legacy native drag compatibility, keyboard
  movement, delete actions, and listener/observer teardown. It never mutates
  Markdown directly; the shell supplies guarded move/delete transactions.

The frontend may request a render or patch, but it never treats rendered HTML
as an editable document model.

## Native ownership

`src-tauri/src/lib.rs` registers plugins, menus, commands, and the single
instance boundary. `src-tauri/src/security.rs` is the path, URL, asset, and
capability boundary. `src-tauri/src/markdown.rs` coordinates Comrak rendering,
sanitization, diagnostics, and rendered metadata; source-map construction and
coordinate helpers are kept in `markdown_source_map.rs`.

The store is split by domain and reexported through `store.rs` so existing
command registration and tests retain one stable surface:

| Module | Owns |
| --- | --- |
| `store.rs` | save/conflict/lifecycle orchestration, atomic writes, watchers, and reexports |
| `store_types.rs` | shared state, IDs, errors, grants, and initialization |
| `store_workspace.rs` | workspace open/refresh, scan, tree, FTS indexing, and search |
| `store_documents.rs` | document open/read/render and document-record helpers |
| `store_assets.rs` | local/remote asset resolution, staging, and consolidation |
| `store_paths.rs` | native pickers, one-use path grants, and bounded imports |
| `store_recovery.rs` | recovery snapshot save, list, restore, and discard |

The document open/read/render path is one blocking native worker transaction:
read bytes, decode authored format, render/sanitize, build the source map, and
return the document result. Do not reintroduce duplicate reads or a second
frontend render for the same accepted result.

### Rendered-output wire format (`MDRF` frame)

`create_untitled_document`, `open_document_grant`, `open_workspace_document`,
`open_document_link`, `read_document`, `restore_recovery`, `save_document_as` and
`render_source` return one raw binary IPC response (`tauri::ipc::Response`, an
`ArrayBuffer` in the webview), not a JSON document. `render_frame.rs` encodes it;
`src/lib/rendered-frame.ts` decodes it inside `ipc.ts`, so every caller still
receives `OpenedDocument` / `RenderedSource`.

- Layout (all little endian): 28-byte fixed header (`MDRF`, version, kind, flags,
  five section lengths), then header JSON, source UTF-8 (opened documents only),
  HTML UTF-8, the columnar source map, and the packed sourcepos table. Unknown
  magic or versions are rejected with a clear error; a version bump is how the
  layout changes.
- Header JSON carries only the small structured parts (ids, meta, headings, links,
  issues, `sourceMap.version/sourceHash`, render strategy, and block HTML
  *byte ranges*). HTML and source travel as raw bytes with no JSON escaping.
- The map is columnar: interned kind table, one kind byte per span, start deltas
  and lengths as LEB128 varints, and sparse side tables for attributes, repeated
  `(kind,start,end)` occurrences, and HTML sub-span parents. Map ids are not
  sent: they are rebuilt as `map-{kind}-{start}-{end}-{occurrence}` (or
  `{parent}#html-link-{n}`), byte-identical to the previous JSON ids, so the
  snapshot cache, block cache and selection bridge are unaffected. An id that fits
  no derivation travels explicitly.
- Comrak's ` data-sourcepos="a:b-c:d"` attributes were about half of the HTML
  bytes; they are replaced by one marker byte each plus four small varints and
  restored exactly by the decoder. The sanitized HTML the webview receives is
  unchanged; the packing is skipped for HTML that already contains the marker.
- In the webview the map is a `SourceMap` whose `table` (`span-table.ts`) wraps
  typed arrays. `MappedSpan` objects, id strings and attribute objects are built
  per span on demand and cached; `SourceMap.spans` materialises the whole array
  on first access for consumers that have not moved to the table API. Plain
  `MappedSpan[]` maps (tests, JSON-shaped simulated IPC) get the same API through
  `ArraySpanTable`, so there is one query path.
- `ipc.ts` also accepts plain objects for these commands: simulated-IPC browser
  fixtures and tests return JSON-shaped values. Native builds never produce them.
- Golden files under `src-tauri/test-fixtures/rendered-frame/` pin the two
  codecs together: Rust asserts its encoder reproduces the bytes, TypeScript
  decodes them to the serde JSON and re-encodes to the same sections. After an
  intentional format change run `UPDATE_GOLDEN=1 cargo test golden` and keep both
  test suites green. `lint_document_references` receives only link/image spans.

### Slate and TextPack bundles

`textpack.rs` reads and writes `.slate`, the app's own type, and `.textpack` (both a zip with `text.md`, `info.json` and
`assets/`). The document pipeline needs a path with images beside it, so a pack is
unpacked once to `<app_local_data_dir>/packs/<32 hex>/`; an unchanged pack reopens
without extraction. `user_path` maps the working copy back to the pack, which is
what the UI, Recent, the watcher and conflict checks see. Save writes the pack
first, then the working text, then the link record. Entry names are validated and
sizes bounded before anything is written. `bundle_export.rs` builds packs: it
rewrites only the byte ranges of image destinations and reports every image that
stayed outside. `src/lib/html-export.ts` builds the standalone web page from the
same sanitized render; its CSP allows data images and inline styles only.

A `.slate` differs only by its first entry, an uncompressed `mimetype`
(`application/vnd.deltos.slate+zip`), so systems can recognise it by content and
renaming it to `.textpack` still works.

`src/lib/print-page.ts` prints that same page: it sits hidden beside the app in a
shadow root, because the reader is one fixed screen that draws lazily. Android
has no `window.print`, so `print_page` opens the system dialog from Kotlin.

### Phone documents

`mobile_library.rs` gives a phone one workspace, "My documents", in private
storage (on iOS the app's Documents folder). It uses the ordinary workspace
commands. Deleting moves an entry to "Recently deleted"; deleting it there is
final. `begin_share` reserves a cache file, the export commands write it, and
`share_exported` hands the system share sheet a read-only reference.

### Name change

`legacy_data.rs` copies the data folder of Markdown Desktop
(`com.markdownnative.desktop`) once, on desktop, and leaves the original.
Settings keys, environment variables and the library crate keep their old names.

### Workspace file changes

`store_files.rs` owns create, rename, move, duplicate, trash and reveal. The
webview sends workspace-relative paths; Rust resolves each one inside the root,
validates names for all desktop systems, and never overwrites. A move first
computes the new text of every document that links to (or from) the moved entry by
byte range, then renames, then writes those documents if they are unchanged on
disk. Documents with unsaved edits block their own move and are never rewritten.
`src/lib/file-actions.svelte.ts` owns the order of operations in the UI, and
`src/components/FileDialogs.svelte` loads on first use.

### Cloud storage

This is about opening documents; copies to an account are under "Places".
`cloud_folders.rs` finds folders that a vendor's
desktop client syncs and offers them as dialog starting points through opaque ids;
the user still picks the file or folder. `is_online_only` keeps indexing, search
and link updates from downloading placeholder files. Phones reach cloud providers
through the system document picker.

### Places: backup and sync

`src-tauri/src/places/` copies documents to storage the user owns. `backend.rs` is
the trait that `folder.rs`, `webdav.rs`, `sftp.rs`, `ftp.rs`, `smb.rs`, `gdrive.rs`
and (iPhone only, never run) `icloud.rs` implement, and adds retry and upload through a temporary name. `engine.rs` compares both sides with the
base in `manifest.rs` (SQLite in app data, one row per file) and works file by file,
so a run can stop anywhere and the next one goes on. `host.rs` is the app's side:
write locks, open documents with unsaved text, earlier versions and the trash.
`run.rs` is one run and needs no `AppHandle`. `schedule.rs` starts runs while the app
is open. On Android, `BackupWorker.kt` (WorkManager, hourly and after leaving the
app) calls `background.rs` through JNI, without a window or Tauri.

- An unreachable or missing side ends the run. An empty side, another device's
  folder, or more than 20 files and 25% deleted at once ends it with a question.
- A backup never deletes. Replaced files move to `.deltos-versions/` for 30 days.
- A sync keeps both versions of a conflict and moves deletions to the trash, or to
  `Recently deleted` at the place. `.deltos/groups.json` is merged instead.
- Samba: encryption is demanded first; going without needs consent. The first part
  of a folder is the share.
- Google Drive: permission `drive.file` only. `google.rs` signs in through the
  browser (PKCE, loopback) or Play services (`GoogleAccessPlugin.kt`). Drive has ids
  and allows equal names; folders of one name count as one. Offered only in builds
  with a client id (`docs/GOOGLE-DRIVE.md`).
- In the background, passwords are opened by `SecretVault.kt` and handed over per
  run. A file with unsaved text in recovery is left alone.
- Names from servers pass `path.rs` before any use.
- The webview gets session ids, tokens and folder names. Passwords go one way, to
  `vault.rs`: the system's password store, or the Android Keystore through
  `SecretVaultPlugin.kt`.

`src/lib/places.ts` has the typed calls and all wording, `places.svelte.ts` the
state, and `PlacesPanel.svelte` and `PlaceDialog.svelte` the interface.

### Documents of other apps

Word, Excel, PowerPoint, OpenDocument, CSV/TSV, HTML and Google files are opened as
a page and saved as `.slate` or Markdown. The original is only read.

- **Way in.** The picker, drops, start arguments and Android intents hand the
  webview an ordinary one-use `import` grant (`convert_commands::grant_kind`).
  `App.svelte` passes it to `src/lib/convert`, which loads its dialogs on first use
  and shows one file at a time.
- **Conversion.** `convert.rs` has one pure entry, `convert_document(name, bytes)`,
  with one module per kind in `src/convert/`. All of them write through `model.rs`,
  which escapes text, checks the real type of pictures and collects the notes about
  what was left out. `package.rs` and `xml.rs` bound entry count, sizes, expansion
  ratio and nesting; a DOCTYPE is refused, and relationships never leave the file. A
  panic in a parser becomes an error message. HTML is the exception: it goes through
  the webview's sanitizing `htmlToMarkdown`, because that needs a DOM.
- **Staging.** A result lives as an unsaved (`untitled:`) document under
  `<app_data>/untitled/converted/<id>/` with its pictures in `assets/`, so preview,
  editing, recovery and Save as work as for any new document. Closing the dialog
  discards it; the rest is removed at a later start unless recovery needs it.
- **Google.** A `.gdoc`/`.gsheet`/`.gslides` stub holds only an id and is never shown
  as text. `google.rs` rebuilds the export address from the checked id, allows only
  `docs.google.com` and `*.googleusercontent.com` over HTTPS for every redirect, and
  bounds size and time. Only the button in `GoogleLinkDialog.svelte` starts a request;
  there is no sign-in. On Android, Drive exports a picked Google file itself
  (`describeDocument` in `FileIntentPlugin.kt`), always as an Office file.

### Mobile file handling (Android and iOS)

Phone pickers return `content://` URIs (Android) or security-scoped URLs (iOS),
not paths, so the desktop path pipeline is bridged rather than replaced. The
webview never sees a URI and has no `fs:*` capability; everything below runs in
Rust (`mobile_files.rs`, `mobile_intents.rs`).

- **Import model.** A picked or shared file is read through the Rust side of
  `tauri-plugin-fs` (bounded by the same ceilings as the desktop readers, never
  truncated), its name sanitised (one path component, NTFS/bidi/control
  characters removed, Windows device names neutralised, stem capped in
  characters *and* bytes so it fits a 255-byte `NAME_MAX`), and copied to
  `<app_local_data_dir>/imports/<32 lowercase hex>/<name>`. That private copy is
  the document: ordinary Save writes it atomically with the normal conflict and
  recovery logic, then `spawn_write_back` updates the original off-thread. The
  `.import-source` record beside the copy holds the original's URI and the SHA-256
  of what was last read or written there; the original is replaced only while it
  still matches (`write_back`), and the result reaches the UI as `original-saved`.
  Opening the copy checks for a newer original (`spawn_refresh`); only a copy
  without edits is replaced. Kotlin takes a persistable grant so this survives a
  restart when the provider allows it. In the UI it is an **imported copy**; the TypeScript predicate
  is `isPrivateImportPath(path)` and `recentDocumentSummary(path)` yields the
  `{ name, detail }` pair for Recent lists (detail is "Imported copy" or the
  parent folder name, never a raw path).
- **Android Open Markdown picker.** `tauri-plugin-dialog` maps filter extensions
  to MIME types with `MimeTypeMap`, drops the unknown ones and falls back to
  `*/*`, so on Android its `Markdown` filter listed every file. `choose_file`
  therefore routes Android + `ImportKind::Markdown` open to
  `mobile_intents::pick_markdown_document`, which calls the in-repo Kotlin plugin
  command `pickMarkdown`: `ACTION_OPEN_DOCUMENT` without `CATEGORY_OPENABLE` (which
  would hide Google files), type `*/*` with the MIME list `DOCUMENT_MIME_TYPES`.
  Files of other apps go to the converter (see above). Because the list admits other
  files, Rust checks the provider display name (`require_markdown_display_name`:
  Markdown extension, non-empty stem, no separators/control characters) before
  opening the URI, and refuses with "Only Markdown files (.md, .markdown,
  .mdown, .mkdown) and .textpack bundles can be opened."; nothing is staged on refusal. Accepted URIs
  use the unchanged import flow (one-use grant, `stage_or_reuse_import` dedupe).
  The command is called only from Rust, so no capability changes. Save As,
  asset/HTML/Word imports and iOS still use the dialog plugin.
- **Save As is an export.** `pick_save_path` stages a private target and keeps
  the destination URI in `PendingExports` (bounded, oldest evicted);
  `save_document_as` writes the bytes to the URI and to the private copy, then
  opens the private copy. The exported file is that copy's original from then
  on, so ordinary Save updates both.
- **Names.** On Android the display name is read with core Tauri's
  `PathResolver::file_name`, which queries `OpenableColumns.DISPLAY_NAME`
  (maintained in `tauri`; no extra dependency). If the provider yields only an
  opaque id, the copy is named after the first `# heading`
  (`mobile_files::refine_name`) and otherwise "Imported document".
- **Open with / Share to.** `src-tauri/mobile-android/FileIntentPlugin.kt` is a
  minimal in-repo Tauri Android plugin (no new dependency). It is registered by
  `mobile_intents::init` through `register_android_plugin`, collects only the
  references in `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE` intents
  (`content:` URIs, never this app's own FileProvider, or shared text) and sends
  them over a `Channel`. Rust validates them (`parse_batch`), imports them
  through `import_shared_uri` / `import_shared_text` (a `.txt` becomes `.md`),
  then issues an ordinary one-use document grant. Delivery tolerates a cold
  start: `IncomingDocuments` queues paths until the frontend calls
  `startup_paths` (which drains the queue and marks it ready); later imports are
  pushed with the existing `startup-paths` event. A failed import emits
  `open-with-failed` (message string) for the UI to surface.
  `scripts/android-versions.mjs` (run by `pnpm android:init`, or alone) copies
  the Kotlin file into the git-ignored generated project and adds the managed
  intent-filter block to its manifest; both steps are idempotent.
- **Cleanup.** At startup, import folders untouched for 30 days are removed
  unless Recent or an unrestored recovery snapshot still names a file in them;
  only folders named like our random ids are ever touched and symlinks are not
  followed.
- **Workspaces.** Folder workspaces are not supported on phones:
  `pick_workspace_path` returns an immediate error on mobile.
- **Resume after process death.** `settings.rs` keeps a `resumeDocument` marker
  (set by `remember_recent` and `set_resume_document`, which only accepts a file
  already in Recent or Pinned; pruned whenever Recent is edited or cleared).
  With nothing else to open at launch, `resume_last_document` (mobile only) hands
  the webview the same one-use grant a Recent click gets, after re-checking that
  the file is still a remembered, existing Markdown file. A launch whose intent
  carried documents (`IncomingDocuments::launched_with_items`, noted before the
  import finishes) never resumes, and the webview clears the marker when the
  reader closes the last document. The reader session then returns silently to
  the remembered position (`armSilentResume`, one shot, 20 s) instead of
  offering "Continue". Unsaved-edit recovery is independent and keeps its dialog.

### Android system chrome, splash, back and HTTPS

- **Bars follow the theme.** The page draws behind the status and navigation
  bars (edge-to-edge is enforced at targetSdk 35+), so their colour is whatever
  the shell paints there; only icon contrast needs native help.
  `src/lib/android-chrome.ts` samples the computed `.app-shell` background
  (whatever the theme mechanism is), normalises it to `#RRGGBB` and calls the
  `set_system_chrome` command (`mobile_chrome.rs`, which validates the colour
  and forwards it to `SystemChromePlugin.kt`). Kotlin sets the window and
  webview background, light/dark bar icons, and removes the three-button
  navigation scrim. Non-Android builds accept and ignore the call.
- **Cold start.** The same call persists the colour in `SharedPreferences`.
  `MainActivity` restores it before the webview exists, and on Android 13+
  also selects the splash theme nearest to it (`Theme.markdown_desktop.Starting.<Id>`,
  palette in `scripts/android-versions.mjs`, mirrored in Kotlin and checked by
  a test) so a Black or Sepia launch never flashes the day/night default.
  Android 12 keeps the system day/night split.
- **Splash.** `androidx.core:core-splashscreen` gives one splash on every API
  level: the launcher artwork (padded into the circle the system draws) on the
  theme background, held until the first `set_system_chrome` call (the UI has
  painted) or 2.5 s. Launcher icons (adaptive, legacy, monochrome) and the
  splash icon are rendered from the root `icon.png` by `scripts/android-icons.mjs`
  into `src-tauri/mobile-android/res/`; `scripts/android-versions.mjs` installs
  them. `pnpm tauri icon` output is not used on Android because its foreground
  is larger than the adaptive safe zone.
- **Predictive back.** The manifest opts in (`enableOnBackInvokedCallback`).
  Tauri's `AppPlugin` only intercepts Back while the webview can go back, so
  the web `BackGuard` (one history entry while any overlay is open) takes the
  gesture to close the topmost sheet/drawer, and with nothing open the system
  plays its own back-to-home animation and `MainActivity` ends the process.
- **Phone menu, view toggle and full screen.** The app bar's hamburger opens
  `AppMenuDrawer.svelte`, a left slide-in `Dialog` (so it shares the dialog stack,
  Escape/scrim close and Back handling) that carries every action the former
  3-dot menu had plus the Rendered | Raw | Split control. Phones have no bottom
  bar; the bar stays in the DOM as a zero-height anchor for the status live
  region. One app-bar button flips Rendered and Raw. User-facing view names
  live in `view-labels.ts` (internal ids stay `rendered|source|split`).
  Full screen reuses `readerFullscreen`: the phone overlay
  (`ReaderFullscreenBar.svelte`) is absolutely positioned so toggling it never
  reflows the page, and `setImmersive` (TS `android-chrome.ts` -> Rust
  `set_immersive` -> `SystemChromePlugin`) hides the system bars with
  `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`. `MainActivity` re-applies it on
  window focus and configuration changes and clears it on destroy, so a
  recreated activity never starts immersive. Entering full screen does not
  focus the overlay on phones: a programmatic focus makes WebView place a caret
  at the end of the document, which the selection bridge would mirror and
  scroll to.
- **Raw on a phone.** Raw is a reading view: the CodeMirror source is
  read-only (no caret, no keyboard) and the formatting bar is mounted only
  while editing (the pencil). Switching Rendered <-> Raw carries the place as an
  authored source offset (`raw-view-position.ts`, `source-viewport.ts`) instead of
  restarting at the top. Packaged builds carry a style nonce, which makes the
  browser ignore `'unsafe-inline'`; CodeMirror's injected `<style>` therefore
  needs `EditorView.cspNonce` (`csp-nonce.ts`) or the editor loses its layout
  (the Raw view could not scroll on a device). Generated diagram SVG has the
  same problem and goes through `setStyledMarkup`. The dev server does not
  enforce this policy; `pnpm smoke:fidelity` does. The policy also allows
  `'wasm-unsafe-eval'` (Graphviz is WebAssembly) and Tauri's own IPC origin in
  `connect-src`, without which IPC falls back to a slower channel.
- **HTTPS.** reqwest's `rustls` default verifies certificates with
  `rustls-platform-verifier`, which on Android panics ("Expect
  rustls-platform-verifier to be initialized") unless a Java component is
  shipped and initialised, and the failing command never answered.
  `remote_tls.rs` gives Android clients the bundled Mozilla roots
  (`webpki-root-certs`, `ClientBuilder::tls_certs_only`) and leaves every other
  platform on the OS verifier. Trade-off: a user-installed CA is not trusted
  on Android, so such a host fails closed. DNS pinning, redirect refusal and
  size limits are unchanged.

## Split view

Split shows the rendered pane (left) and the Raw source pane (right) so the same
text can be compared in parallel. Two mechanisms make that true; both work from
the revision-bound source map, never from pixel ratios.

- **Two-way mirrored selection.** Selecting in the rendered pane paints exactly
  that range in the Raw pane (`MarkdownEditor` `mirrorSelection`, a decoration
  with class `cm-mirror-selection`; CodeMirror's own selection layer is hidden
  while a mirror is shown). Selecting in Raw paints the exact text in the rendered
  pane through the CSS Custom Highlight `markdown-source-selection` plus the
  `.map-source-selected` block cue. The mirror never moves the caret, never takes
  focus, and never edits; clearing the origin selection clears the mirror.
  Colours come only from `--mirror-selection-bg/-text` (every theme, checked by
  `themes:contrast`, forced-colors maps both to `Highlight`/`HighlightText`) and
  carry a dotted underline so colour is not the only cue. Reveals scroll the peer
  only when the target is not already in view.
- **Linked scrolling** (`src/lib/split-scroll-link.ts`). The pane the user is
  driving (wheel, touch, keyboard, pointer, focus within the last second) defines
  the document position at its top edge (`renderedTopPosition` /
  `SourceViewport.topPosition()`); the peer scrolls to the same fractional source
  offset (`scrollRenderedToPosition` / `scrollToPosition`). Writes are
  rAF-coalesced, echoes of our own writes are ignored (±2 px, 600 ms), scrolls on
  the non-driving pane never drive, and a geometry change (resize, CodeMirror
  height re-measure) re-aligns only while the panes are still aligned. Near the
  document ends the mapping eases to each pane's own limits so both ends are
  reachable. Link scrolling is the persisted setting `splitLinkScroll`
  (boolean, default on; validated in `settings.rs`), toggled from the desktop
  Split controls or the phone app menu's Reading section. It replaces the old
  selection-time `pane-scroll-sync` nudge.
- **Gates.** `pnpm smoke:split` (real Rust frame, 1440x900, real mouse, themes
  paper/ink/contrast-dark, CRLF page) and the phone-landscape gate (touch pans,
  switch, mirror) assert mirror text, focus, latency and scroll accuracy in source
  lines.

## Revision and selection contract

Markdown source is authoritative and source maps are revision-bound. A mapping
is usable only when its source text, map, and source hash describe the same
rendered revision. Source-map ranges are end-exclusive byte ranges against the
exact authored source revision; UTF-16 editor offsets and CRLF conversion are
handled explicitly at the CodeMirror boundary.

Selection flow is symmetric:

1. A rendered text/object selection resolves through the current map to a
   source range, then updates CodeMirror and the rendered selection state from
   the same transaction.
2. A source selection queries the indexed map for overlapping owners and
   projects back to rendered text or a complete mapped object span.
3. A cross-block rendered drag remains a cross-block selection; it is not
   collapsed to the first object under the pointer.
4. Any stale source, map ID, hash, or revision is rejected rather than guessed.

Six-dot block handles and their adjacent delete actions belong to the dedicated
`src/lib/markdown-view-block-controls.ts` non-contenteditable control layer.
Handles track the active pointer from the window capture phase so
nested editor handlers cannot swallow movement or release events. The drop
target resolves through the current mapped DOM and a per-gesture block-bounds
snapshot when pointer capture or WebView hit-testing retargets the event; the
snapshot is refreshed on containing-scroll and resize events, not per pointer
move. Nearby whitespace can resolve to its nearest block. Drops are explicitly
vertical `before`/`after` operations; there is no misleading side-by-side edge
zone because arbitrary columns do not have a safe portable Markdown source
representation. A drop then uses
`src/lib/block-move.ts` to patch only safe mapped source ranges; opaque source
content crossed by the move remains a hard refusal, not content to relocate.
Delete uses the same current map/revision guard and removes only the selected
root block plus a safe adjacent whitespace gap, so undo restores the exact
source range and opaque Markdown is never crossed. Rendered insertion zones use
the same `slash.ts` command registry as CodeMirror, including dialog-backed
commands, and carry an explicit source caret so a command is inserted at the
visible gap rather than guessed at document end.

Visual edits produce bounded source patches. Unrelated Markdown is never
reserialized from rendered HTML. Inline source-map fallback attachment groups
links, images, and semantic marks by their nearest mapped block owner before
using a global order fallback, so repeated marks in separate blocks cannot
steal each other's IDs. Save, undo/redo, recovery, and external-change
handling operate on the same source/revision tuple. List indentation also
requires a real preceding compatible list line; Tab cannot manufacture a
visually indented line that Markdown would parse as an unrelated block.

The rendered editor is intentionally a structured projection rather than a
free-form HTML editor. Direct headings, paragraphs, leaf list items, supported
inline marks, table cells, task state, images, and details summaries have
  bounded visual transactions. Nested-list containers, unresolved references,
  arbitrary raw HTML, soft-wrap ambiguities, and syntax-heavy fences expose a
  clear source escape hatch. Resolved reference links/images and constrained
  raw-HTML link attributes are safe property transactions but not DOM
  reserialization surfaces. That boundary is a quality feature: a visual
  control that can silently flatten Markdown is worse than a source-assisted
  object that says exactly why it needs source editing.

## Performance invariants

- Render requests are latest-only per tab; pending work coalesces and stale
  completions cannot publish state.
- Large-source rendering uses the existing native worker and incremental block
  cache where its invalidation contract is valid; unsafe cases fall back to a
  complete render.
- Document navigation exposes a two-phase loading surface and yields before
  large source/HTML commits so native work and WebView mounting are visible as
  work rather than a frozen previous document. The loading state is generation-
  guarded so stale opens cannot dismiss a newer document's indicator.
- Large rendered HTML (over the size/block threshold) is mounted in time
  slices by `lib/large-document-mount.ts`; see "Time-sliced mounting" below.
  Reader-only large documents additionally use native `content-visibility: auto`
  containment, reducing offscreen paint/layout work without removing mapped
  nodes. A single unusually large top-level block still uses the safe full
  parse path; a windowed DOM is intentionally outside the editable
  source-preserving editor contract.
- This remains progressive mounting rather than destructive virtualization. The
  current editor keeps the complete trusted DOM once mounted because source-map
  attachment, browser selection, contenteditable caret ownership, and
  cross-block drag geometry all depend on stable neighboring nodes. Reader mode
  uses browser-native containment instead of replacing offscreen blocks with
  guessed placeholders. Do not introduce a windowed DOM into the editing
  surface without scroll-anchor, selection, IME, drag, and source-projection
  acceptance evidence.
- No main-thread pass over a document-sized structure may be one task. Loops that
  scale with block, node, or span count are written as generators and driven in
  time slices (`lib/cooperative.ts`); see "Time-sliced mounting" below.
- Render snapshots are bounded by count and HTML size and reuse only already
  produced output.
- Source-map overlap queries reuse an index rather than scanning and sorting
  every mapped span for each selection event.
- Split-pane scroll synchronization is coalesced through animation frames;
  it does not run layout work for every intermediate event.
- Mermaid, Graphviz, CodeMirror, Mammoth, and other expensive optional paths
  remain lazy/on-demand. Optional chunks must not enter the startup graph.
- Video, provider embeds, diagrams, and math use near-viewport enhancement.
  Their loading affordance appears only after a short delay, so fast content
  does not flicker while slow optional work remains visibly in progress. Local
  and direct video reads stay bounded because the current native media bridge
  returns a validated data URI.
- Image and diagram previews reuse already-resolved/sanitized display data; they
  do not trigger a source read, serialization, or render. Mermaid diagrams use
  native SVG text so the sanitizer cannot remove labels as HTML `foreignObject`
  content.
- New extraction must not add a render, source serialization, filesystem read,
  observer, or reactive invalidation to the typing or selection hot path.

### Time-sliced mounting

Opening a large document must show the first screenful at once and keep every
main-thread task short, on a phone-class CPU as well as on desktop.

- **Yield primitive** (`lib/task-scheduler.ts`): `scheduler.yield()` where
  available, then `scheduler.postTask({ priority: 'user-visible' })`, then a
  `MessageChannel` task. Work is never paced by `requestAnimationFrame`: a
  throttled or software-composited WebView can run at a few frames per second,
  and one chunk per frame turned a 128 KiB document into a minute-long mount.
  A slice (`DEFAULT_SLICE_BUDGET_MS`, 7 ms) ends at its time budget or when
  `navigator.scheduling.isInputPending()` reports input.
- **Progressive reveal** (`mountRenderedHtml`): into an empty host, the first
  `FIRST_REVEAL_BLOCKS` blocks are parsed and appended, the host is yielded to
  paint, and the rest follows in document order in the background. A host that
  still shows a previous revision is rebuilt off-DOM and swapped at the end so
  its scroll position is kept. Blocks are streamed (`streamTopLevelHtml`)
  rather than split in one pass.
- **Chunk wrappers** (read-only mounts, `wrapChunks`): beyond the first
  screenful, runs of up to 48 blocks sit in a `<div data-mount-chunk>` with
  `content-visibility: auto` (inherited from the `.read-only-large > *` rule)
  and a `contain-intrinsic-size` estimated from the laid-out first screenful.
  Layout cost per frame grows with the number of direct children of the host
  (about 0.6 ms per child at 4x CPU slowdown); 16k top-level blocks made each
  frame of a 1 MiB mount cost hundreds of milliseconds and the mount 80 s.
  Code that enumerates blocks must use `topLevelBlocks(host)`, which looks
  through the wrappers, and must not assume `host.children` are blocks. Editable
  mounts never use wrappers.
- **Staged stages after the DOM**: source-map attachment
  (`attachSourceMapIdsAsync`), decoration (`decorateRenderedRootAsync`), the
  mapped-element/selection index (`buildMappedElementIndexAsync`), attachment
  enhancement and KaTeX run as generators with a sync driver and a sliced driver
  (`runSteps` / `runStepsSliced`); `sortInSlices` replaces monolithic sorts.
  Each walk iterates top-level children instead of one `querySelectorAll` over
  the whole tree. Source-map attachment still runs once after the last block is
  present because the raw-HTML/inline fallback pairing is document-global.
- **Signals**: `host.dataset.mountState` is `partial` while a revision is
  mounting and `complete` after attachment; a `markdown-mount-progress` event
  (detail `MountProgress`: phase, mounted/total blocks, complete) fires per slice;
  `whenFullyMounted(host)` resolves when the revision is complete. Features that
  need map ids, the element index, heading ids, or folding (selection mapping,
  find highlights, outline, reading-position restore) wait for `onRendered` /
  `whenFullyMounted`; scroll and reading work immediately.
- **Oversized blocks**: a single top-level container (list, table, footnote
  section, details...) of at least `HUGE_FRAGMENT_CHARS` (64 KiB) is not parsed
  in one call. Its empty shell is created first and its children are streamed,
  parsed and appended in time slices (recursing into oversized children up to
  four levels); `<pre>`/`<p>` and other non-container tags fall back to one parse.
- **Spacing parity**: a `content-visibility` wrapper is an independent formatting
  context, so margins of the blocks at its edges would stack instead of
  collapsing. `compensateChunkMargin` gives each wrapper a negative top margin of
  the smaller of the previous block's collapsed bottom margin and its own first
  block's collapsed top margin; the first screenful is mounted with
  `content-visibility: visible` so list/quote margins collapse like the chunks.
  `pnpm measure:mount <dir> --parity` compares the chunked and unwrapped layout
  heights in Chromium (measured drift 0 px at 128 KiB and 1 MiB, against 480 and
  3,596 px without the compensation).
- **Diagnostics**: `analyzeMarkdownSteps` is a generator (scan yields every 128
  lines, each reported issue is its own step), driven by `analyzeMarkdownAsync`
  from `App.svelte` and abandoned when the source, profile or tab changes.
- **Block handle positions** read every block rectangle before writing any
  handle position; the interleaved read/write forced a full layout per block and
  made opening an editable 1 MiB document effectively hang. Editable mounts still
  do not use chunk wrappers, and handle/insertion-zone/visual-block creation is
  synchronous (the remaining editable long tasks are one forced layout of the
  fully mounted document).
- Geometry reads (`getClientRects`, `getBoundingClientRect`) of an element inside
  a skipped `content-visibility` chunk force layout of that chunk. Scans over
  all blocks or headings must binary-search by position
  (`lastRenderedAtOrAbove`), never test every element.
- Measure with `node scripts/measure_mount_tasks.mjs <frame-dir> --throttle 4`
  (`--profile` / `--trace` attribute the longest tasks); this is not a gate.

## IPC and security invariants

- After the initial native picker/startup boundary, the UI uses opaque document,
  workspace, and grant IDs rather than arbitrary filesystem paths.
- Rust revalidates workspace-relative paths, one-use grants, symlink/canonical
  boundaries, local assets, remote HTTP(S) destinations, redirects, and SVG
  content.
- Rendered HTML is sanitized and the webview has explicit Tauri capabilities
  and CSP; untrusted Markdown remains inert. Video/source elements are resolved
  only inside the authorized document/workspace and under a 32 MB limit.
  Provider iframes are restricted to HTTPS YouTube, Vimeo, and Google Drive
  embed origins; arbitrary frames are removed before HTML reaches the webview.
- Tauri command names are compatibility contracts. Refactors may move command
  implementations, but must preserve command names, argument meaning, and
  result shape unless a migration is explicitly approved.

## Refactor policy

The safe order for reducing large files is:

1. extract pure types/transitions and add focused tests;
2. extract one cohesive native domain while preserving command attributes and
   crate-local reexports;
3. extract one callback-bounded frontend controller while preserving the
   shell's state authority;
4. run `pnpm check`, focused tests, the full frontend suite, native formatting,
   Clippy, native tests, production build, and the relevant packaged smoke;
5. update this document and `MEMORY.md` with the new owner and evidence.

Avoid arbitrary line-count-driven wrappers. A module is justified when it has
one cohesive responsibility, a stable input/output boundary, and tests or
runtime evidence that demonstrate it did not duplicate work.

<!-- BEGIN GENERATED FILE INVENTORY -->
## Cold-start file inventory

This section is generated by `pnpm architecture:refresh` and validated by
`pnpm architecture:check`. It intentionally excludes this document itself,
generated output, dependency trees, and build artifacts. Bytes are raw UTF-8
file sizes; lines are logical source lines with a terminal newline excluded.
The check enforces the file set and each file summary; line and byte counts
are a snapshot from the last refresh and are not enforced, so editing a file
does not by itself make the check fail.

Inventory totals: 621 files / 130,721 lines / 5,552,522 B. Runtime (excluding this generator): 420 files / 99,167 lines / 4,261,104 B. Tests/benchmarks: 177 files / 15,588 lines / 712,747 B.

### Read first

| Priority | File | Why it matters |
| ---: | --- | --- |
| 1 | `AGENTS.md` → `ARCHITECTURE.md` → `README.md` | Operating contract, stable ownership map, and user/developer workflow. |
| 2 | `src/App.svelte` → `src/components/DocumentSurface.svelte` | Shell state authority and the two-pane document surface. |
| 3 | `src/lib/document-revision.ts` → `src/lib/selection-bridge.ts` → `src/lib/source-map.ts` | Exact revision-bound selection and source-coordinate contract. |
| 4 | `src/lib/render-controller.ts` → `src/lib/rendered-snapshot-cache.ts` → `src/lib/latest-task-queue.ts` | Render coalescing, stale-result protection, and bounded reuse. |
| 5 | `src-tauri/src/lib.rs` → `src-tauri/src/store.rs` → `src-tauri/src/markdown.rs` → `src-tauri/src/security.rs` | IPC registration, persistence, rendering, and native security boundaries. |
| 6 | `src-tauri/src/store_*.rs` → `src-tauri/src/source_format.rs` → `src-tauri/src/markdown_source_map.rs` | Native domain ownership and authored-source preservation. |

### Largest maintained runtime files

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src/App.svelte` | 4,385 | 191,957 B | Stateful shell authority for tabs, modes, selection, lifecycle, commands, conflicts, recovery, and UI orchestration. |
| `src-tauri/src/markdown.rs` | 2,348 | 87,439 B | Comrak rendering, sanitization, diagnostics, metadata, and render orchestration. |
| `src-tauri/src/mobile_files.rs` | 2,033 | 80,263 B | Android/iOS storage adapter: bounded import of picked URIs to private working copies, name sanitizing, Save As export and stale-import cleanup. |
| `scripts/mobile_document_browser.mjs` | 847 | 61,650 B | Playwright gate for the phone document surface: reading metrics, welcome, find bar, block handles and desktop invariance. |
| `src/components/EditorRibbon.svelte` | 1,048 | 59,117 B | Editing ribbon actions for formatting, insertion, block movement, and review controls. |
| `src/styles/app-shell.css` | 538 | 51,095 B | Application shell layout, panes, toolbar, tabs, dialogs, menus, and shared visual tokens. |
| `src/lib/source-map.ts` | 1,205 | 50,474 B | Source-map range ownership, byte/character conversion, and mapped selection resolution. |
| `src-tauri/src/places/tests.rs` | 1,442 | 49,118 B | Engine and backend tests against the in-process servers. |
| `src-tauri/src/places/test_smb.rs` | 1,266 | 47,542 B | A small SMB server for the tests. |
| `src-tauri/src/settings.rs` | 1,244 | 46,952 B | Rust-owned settings and recent-documents commands with fixed keys, schemas, size caps, and legacy-store migration. |
| `src-tauri/src/places/engine.rs` | 1,349 | 46,310 B | Backup, two-way sync and restore: compares both sides with the base, asks before mass deletions. |
| `src-tauri/src/render_frame.rs` | 1,126 | 43,165 B | Binary MDRF IPC frame encoder: raw HTML, packed sourcepos attributes, and the columnar varint source map returned by render commands. |

### Frontend UI, components, and styles

Start with `App.svelte` for state ownership, then move to the focused component or stylesheet named by the behavior under investigation.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src/App.svelte` | 4,385 | 191,957 B | Stateful shell authority for tabs, modes, selection, lifecycle, commands, conflicts, recovery, and UI orchestration. |
| `src/components/AppDialogs.svelte` | 199 | 13,880 B | Application dialogs (settings, about, conflict, recovery, update) composed from the shared Dialog component. |
| `src/components/AppMenuDrawer.svelte` | 272 | 15,196 B | Phone app menu: left-edge drawer opened by the hamburger (open, reading/view, document, go-to and app actions). |
| `src/components/AppToolbar.svelte` | 163 | 8,848 B | Top application toolbar, document identity, navigation, and primary actions. |
| `src/components/AssistantPanel.svelte` | 360 | 19,392 B | Deferred assistant surface and provider-status UI; no provider calls by default. |
| `src/components/BottomSheet.svelte` | 65 | 3,158 B | Modal bottom sheet built on Dialog for phone secondary actions. |
| `src/components/CommandPalette.svelte` | 44 | 2,760 B | Command-palette dialog and filtered command presentation. |
| `src/components/ContextMenu.svelte` | 150 | 8,900 B | Themed rendered/source context menu surface. |
| `src/components/ConvertDialog.svelte` | 98 | 4,631 B | A document of another app as a page, with notes and what to do with it. |
| `src/components/Dialog.svelte` | 119 | 3,756 B | Reusable native dialog element with stack-aware Escape, focus restore, and modal inertness. |
| `src/components/DialogHeader.svelte` | 25 | 1,075 B | Title row for confirmation and information dialogs: one sentence-case heading, optional status icon, optional icon close button. |
| `src/components/DocumentLoading.svelte` | 25 | 1,139 B | Accessible two-phase document-open and preview-mount loading surface. |
| `src/components/DocumentSurface.svelte` | 350 | 20,561 B | Composes rendered document and lazy source-editor panes with shared selection callbacks. |
| `src/components/DocumentSwitcherSheet.svelte` | 58 | 2,585 B | Phone sheet that lists, switches and closes open documents. |
| `src/components/DocumentTabs.svelte` | 102 | 5,137 B | Document tab strip, active state, close affordances, and tab navigation events. |
| `src/components/DropOverlay.svelte` | 14 | 726 B | Calm full-window overlay ("Drop to open") shown during a file drag; pointer-transparent and counts-only. |
| `src/components/EditorRibbon.svelte` | 1,048 | 59,117 B | Editing ribbon actions for formatting, insertion, block movement, and review controls. |
| `src/components/EmptyState.svelte` | 27 | 1,101 B | Shared quiet empty/error state: icon, one-line title, optional detail and action; no card or illustration. |
| `src/components/ExternalLinkConfirm.svelte` | 23 | 1,164 B | Confirmation dialog before opening an unencrypted (http:) document link in the default browser. |
| `src/components/FileDialogs.svelte` | 211 | 13,429 B | Lazy dialogs for new, rename, move, trash, export and cloud folders. |
| `src/components/FileMenu.svelte` | 86 | 4,588 B | Keyboard-accessible action menu for a workspace file or folder. |
| `src/components/FileTree.svelte` | 303 | 12,925 B | Accessible bounded workspace file-tree rendering. |
| `src/components/GoogleLinkDialog.svelte` | 64 | 3,068 B | Get a Google document by its link, only after a button that says so. |
| `src/components/HomeScreen.svelte` | 87 | 4,229 B | What shows without a document: new, open, and recent documents with their first words. |
| `src/components/Icon.svelte` | 107 | 6,085 B | Shared 24px outline icon set rendered as inline SVG. |
| `src/components/InspectorSidebar.svelte` | 114 | 8,799 B | Outline, links, issues, and properties inspector panels. |
| `src/components/LibraryScreen.svelte` | 569 | 32,317 B | Every document of a folder: places, search, sorting and actions on many. |
| `src/components/LibrarySortMenu.svelte` | 85 | 4,106 B | Sort menu for the workspace tree: name or modified, direction, and folders first. |
| `src/components/LiveFragment.svelte` | 58 | 1,981 B | A diagram, formula, image or other rendered block inside the writing page. |
| `src/components/MarkdownEditor.svelte` | 628 | 30,806 B | Lazy CodeMirror adapter with source changes, selections, Find, and coordinate conversion. |
| `src/components/MarkdownView.svelte` | 720 | 30,480 B | Rendered Markdown DOM, mapped selection, visual editing, drag/drop, and rich-content enhancement lifecycle. |
| `src/components/MediaPreview.svelte` | 172 | 8,464 B | Accessible image, video, embed, and diagram lightbox with outside-click, Escape, close, and bounded zoom controls. |
| `src/components/OutlineList.svelte` | 66 | 3,087 B | Outline rows with scroll-spy current-location marking, mountable in the inspector or a phone sheet. |
| `src/components/OutlineSheet.svelte` | 41 | 1,468 B | Phone Outline bottom sheet: the shared outline rows, current heading centred, closes before it navigates. |
| `src/components/PlaceDialog.svelte` | 401 | 20,822 B | Sets up or changes a place in steps: kind, connection, folder and mode. |
| `src/components/PlacesPanel.svelte` | 158 | 9,080 B | Settings section Backup and sync: status, questions and actions per place. |
| `src/components/QuickOpen.svelte` | 209 | 9,983 B | Keyboard-first file switcher over pinned, recent and workspace files with highlighted fuzzy matches. |
| `src/components/ReaderFullscreenBar.svelte` | 101 | 4,999 B | Renderer-focused fullscreen controls with independent sidebar toggles and reversible exit. |
| `src/components/ReaderRuntime.svelte` | 179 | 6,638 B | Renderless bridge that runs one reader session per document: position memory, folds, progress, find painting, and reader keys. |
| `src/components/ReaderShortcuts.svelte` | 31 | 1,584 B | Dialog listing the single-key reader shortcuts and how to turn them off. |
| `src/components/ReadingQuickControls.svelte` | 22 | 1,395 B | Drop-in text-size stepper for the Read-mode overflow menu and phone reader sheet. |
| `src/components/ReadingSettings.svelte` | 98 | 4,558 B | Settings Reading section: typeface, size, spacing, column width, justify and a live preview. |
| `src/components/RecentDocuments.svelte` | 168 | 8,895 B | Recent-document list with per-item removal, clear-history, and open actions. |
| `src/components/SegmentedControl.svelte` | 44 | 1,372 B | Generic accessible segmented radio control used by the reading settings. |
| `src/components/SettingsModal.svelte` | 69 | 9,675 B | Settings dialog for profile, compatibility, editing, assets, and application preferences. |
| `src/components/ThemePicker.svelte` | 71 | 2,888 B | Accessible theme radiogroup with live swatch previews, grouped Light, Dark and High contrast. |
| `src/components/Toast.svelte` | 44 | 1,763 B | Desktop toast for newsworthy status messages (via src/lib/status-message); the status bar stays the live region. |
| `src/components/UpdateBanner.svelte` | 23 | 912 B | Signed-update status and install confirmation banner. |
| `src/components/VersionsDialog.svelte` | 136 | 6,123 B | Earlier versions of a document: look at one and bring it back. |
| `src/components/WindowedList.svelte` | 170 | 7,334 B | Windowed list that builds only the rows near the viewport of a long list, with listitem positions, spacers and arrow-key navigation across the whole list. |
| `src/components/WorkspaceSidebar.svelte` | 234 | 15,441 B | Workspace open/scan controls, removable/clearable recent documents, search, and file navigation sidebar. |
| `src/main.ts` | 21 | 885 B | Svelte/Tauri application bootstrap and root mount. |
| `src/styles.css` | 43 | 1,661 B | Global style entry point importing the split stylesheet modules. |
| `src/styles/app-shell.css` | 538 | 51,095 B | Application shell layout, panes, toolbar, tabs, dialogs, menus, and shared visual tokens. |
| `src/styles/assistant-panel.css` | 44 | 4,435 B | Assistant panel styling. |
| `src/styles/chrome.css` | 221 | 17,514 B | Desktop chrome scales (type, spacing, motion, radius, elevation) plus toolbar crumbs, tabs, status bar, toast, find bar, edge handles, welcome, empty state, loading, palette, and context menu styling. |
| `src/styles/convert.css` | 35 | 2,994 B | Layout of the conversion and Google link dialogs on every screen size. |
| `src/styles/dialog.css` | 137 | 9,080 B | Native dialog host styling, backdrop, and top-layer resets. |
| `src/styles/editor-ribbon.css` | 152 | 12,454 B | Editor ribbon and formatting control styling. |
| `src/styles/file-tree.css` | 20 | 1,790 B | Workspace file-tree styling. |
| `src/styles/fonts.css` | 48 | 2,376 B | Bundled Literata and Atkinson Hyperlegible @font-face rules (local woff2, font-display swap, no network). |
| `src/styles/home.css` | 36 | 3,761 B | Home screen layout. |
| `src/styles/inspector.css` | 10 | 446 B | Inspector sidebar styling. |
| `src/styles/library-screen.css` | 164 | 15,127 B | Library screen on computers and phones. |
| `src/styles/library.css` | 199 | 9,127 B | Library styles: Quick Open rows, tree pin stars, sort menu, Pinned and Recent groups, with phone sizing. |
| `src/styles/live-editor.css` | 109 | 10,394 B | The writing page: typography shared with reading, widgets, tables and task boxes. |
| `src/styles/markdown-editor.css` | 60 | 5,836 B | CodeMirror/source-editor styling. |
| `src/styles/markdown-view.css` | 265 | 25,958 B | Rendered Markdown, mapped decorations, visual editing, and rich-content styling. |
| `src/styles/media-preview.css` | 34 | 4,375 B | Zoomable image, video, embed, and diagram preview dialog styling with responsive and reduced-motion behavior. |
| `src/styles/mobile-dialogs.css` | 185 | 11,361 B | Phone dialog rules: safe-area bounds and the full-screen Settings page with 48px controls. |
| `src/styles/mobile-document.css` | 527 | 23,732 B | Phone reading page, welcome, find bar and block-handle styles. |
| `src/styles/mobile-edit.css` | 626 | 28,494 B | Phone formatting bar, sheets, source editor, reader bar and media viewer styles. |
| `src/styles/mobile-files.css` | 155 | 4,996 B | Phone styling for the Recent bottom sheet. |
| `src/styles/mobile-landscape.css` | 67 | 3,746 B | Phone-landscape shell styles: slim chrome, edge rails, single-row ribbon and compact welcome. |
| `src/styles/mobile-portrait.css` | 18 | 746 B | Phone-portrait shell styles: compact toolbar, scrolling tabs, stacked welcome and touch-sized controls. |
| `src/styles/mobile-rail.css` | 65 | 3,635 B | Landscape phone controls as a rail along the side. |
| `src/styles/mobile-shell.css` | 613 | 32,519 B | Phone app bar, bottom bar, drawers and sheet-list styles. |
| `src/styles/mobile.css` | 201 | 9,173 B | Shared non-desktop shell styles: safe areas, overlay drawers, scrim and touch affordances. |
| `src/styles/places.css` | 84 | 7,069 B | Backup and sync section and set-up dialog. |
| `src/styles/print.css` | 62 | 3,366 B | Print layout: the prepared page, or the reader as a flowing document. |
| `src/styles/reader-features.css` | 156 | 6,637 B | Reader feature styles: progress hairline, continue chip, heading folds, find highlights, and shortcut list. |
| `src/styles/reader-fullscreen.css` | 27 | 2,972 B | Reader-focused fullscreen shell, sidebar controls, and responsive focus-bar styling. |
| `src/styles/recent-documents.css` | 17 | 1,950 B | Recent-document list styling. |
| `src/styles/settings-appearance.css` | 103 | 8,377 B | Settings theme picker, segmented controls, typeface options, text-size slider and live reading preview. |
| `src/styles/tablet.css` | 30 | 1,787 B | Touch sizes and full-width layout for tablets. |
| `src/styles/themes.css` | 208 | 16,472 B | Theme catalogue: one colour-token block per html[data-theme] id (plus live swatch previews) and Graphviz recolouring. |
| `src/styles/tokens.css` | 60 | 2,959 B | Non-colour design tokens, derived tints and aliases, reading-preference defaults, and ::selection. |
| `src/styles/update-banner.css` | 13 | 1,282 B | Update banner styling. |
| `src/test-support.ts` | 8 | 386 B | Test helper that narrows optional fixtures without non-null assertions. |
| `src/vite-env.d.ts` | 11 | 265 B | Vite environment and asset type declarations. |

### Frontend libraries and contracts

These modules are the preferred home for pure transitions, source-coordinate rules, bounded queues, and testable browser adapters.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src/lib/acceptance-app-support.ts` | 26 | 1,282 B | Shared app-facing callbacks and helpers used by packaged acceptance probes. |
| `src/lib/acceptance-app.ts` | 184 | 9,083 B | Acceptance-probe orchestration through the real application shell. |
| `src/lib/acceptance-bridge.ts` | 326 | 13,924 B | Browser/native acceptance bridge and deterministic probe state. |
| `src/lib/acceptance-input.ts` | 118 | 5,428 B | Synthetic keyboard, pointer, composition, and DOM input helpers. |
| `src/lib/acceptance-runner-types.ts` | 9 | 210 B | Types shared by acceptance runners and probe steps. |
| `src/lib/acceptance-runner.ts` | 110 | 4,696 B | Reusable acceptance step runner and reporting. |
| `src/lib/acceptance-selection.ts` | 209 | 7,628 B | Selection-specific acceptance probes and exact source/render assertions. |
| `src/lib/android-chrome.ts` | 108 | 5,256 B | Android-only reporter that sends the shell background colour to native system chrome whenever the theme, meta theme-color or colour scheme changes. |
| `src/lib/app-dialogs.svelte.ts` | 138 | 4,167 B | Reactive dialog state: which application dialogs are open and the data each needs. |
| `src/lib/app-dom.ts` | 76 | 3,288 B | Single home for shell reads of child DOM state (dirty blocks, map-id lookups, pane roots). |
| `src/lib/app-platform.ts` | 37 | 1,237 B | Platform helpers returning outcomes: external URLs, clipboard, and motion preference. |
| `src/lib/app-settings.svelte.ts` | 209 | 8,554 B | Reactive settings store with change-driven persistence through typed native commands. |
| `src/lib/app-settings.ts` | 194 | 7,505 B | Typed persisted application settings with native and browser fallback boundaries. |
| `src/lib/app-shell.ts` | 77 | 2,806 B | Shared shell contracts, tab construction, and source-map selection helpers. |
| `src/lib/app-startup.ts` | 115 | 5,007 B | Startup sequencing: parallel native event registration, settings load, and startup path opening. |
| `src/lib/app-updater.svelte.ts` | 228 | 7,932 B | Reactive updater controller wrapping update checks, dismissal, and install progress. |
| `src/lib/app-utils.ts` | 84 | 3,937 B | Cross-platform Markdown association/path helpers and safe export escaping. |
| `src/lib/asset-drop.ts` | 29 | 1,101 B | Pure planning for dropped-asset insertion and grant handling. |
| `src/lib/asset-path.ts` | 25 | 1,068 B | Asset-folder normalization and safe relative asset path helpers. |
| `src/lib/assistant-settings.ts` | 80 | 2,930 B | Assistant preference types and persisted setting helpers. |
| `src/lib/autosave.ts` | 61 | 2,131 B | Saves a document shortly after typing stops, one save at a time, with a flush for closing. |
| `src/lib/back-guard.ts` | 111 | 3,783 B | Holds a history entry while a phone drawer or sheet is open so system Back closes the topmost overlay. |
| `src/lib/backlinks.svelte.ts` | 70 | 2,733 B | Keyed backlinks loader with stale-result protection for the inspector. |
| `src/lib/block-move.ts` | 299 | 10,997 B | Source-preserving mapped block movement and valid target calculation. |
| `src/lib/block-selection.ts` | 67 | 2,116 B | Rendered block selection and source-span selection helpers. |
| `src/lib/browser-settings.ts` | 21 | 683 B | Safe local browser-preview setting persistence. |
| `src/lib/caret-reveal.ts` | 64 | 2,862 B | Keeps the edited line above the on-screen keyboard. |
| `src/lib/clipboard.ts` | 8 | 335 B | Lazy clipboard conversion boundary for HTML, text, and image data. |
| `src/lib/code-highlight.ts` | 101 | 5,111 B | Lazy syntax highlighting of rendered code blocks. |
| `src/lib/command-registry.ts` | 161 | 6,298 B | Single command registry feeding the palette, native menu events, and keyboard shortcuts. |
| `src/lib/compatibility.ts` | 47 | 1,628 B | Compatibility-target issue filtering and calm status summaries. |
| `src/lib/context-copy.ts` | 33 | 1,328 B | Context-menu copy resolution for rendered, source, and complete-document content. |
| `src/lib/convert/flow.ts` | 101 | 4,285 B | From an import grant or link to the dialogs and on to a document. |
| `src/lib/convert/google.ts` | 5 | 312 B | First look at a pasted Google link for the dialog. |
| `src/lib/convert/html.ts` | 80 | 3,064 B | Saved web page to Markdown: embedded pictures become files, nothing is loaded. |
| `src/lib/convert/index.ts` | 40 | 1,714 B | Small entry for opening documents of other apps; loads the rest on first use. |
| `src/lib/cooperative.ts` | 105 | 3,827 B | Generator-based cooperative execution: sync and time-sliced drivers, plus a yielding stable merge sort. |
| `src/lib/csp-nonce.ts` | 36 | 1,863 B | Reads the host-injected style nonce so runtime <style> elements (CodeMirror) are not blocked by CSP. |
| `src/lib/data-fences.ts` | 214 | 11,874 B | Local SVG drawings for GeoJSON, TopoJSON and STL code blocks. |
| `src/lib/deferred-metrics.svelte.ts` | 60 | 1,814 B | Debounced document metrics so large edits do not recount on every keystroke. |
| `src/lib/dialog-stack.svelte.ts` | 97 | 3,117 B | Dialog stack that decides which layer Escape and focus restoration apply to. |
| `src/lib/document-diagnostics.ts` | 249 | 9,882 B | Idle-safe local Markdown diagnostics plus filesystem/reference issue merge helpers. |
| `src/lib/document-loading-controller.svelte.ts` | 149 | 5,102 B | Loading-state controller for document open and render with mount-wait timeout. |
| `src/lib/document-loading.ts` | 44 | 1,123 B | Generation-guarded loading phases and human-readable document-size formatting. |
| `src/lib/document-metrics.ts` | 47 | 1,732 B | Bounded document size, line, and character metrics. |
| `src/lib/document-opener.ts` | 113 | 4,710 B | One document-open pipeline with a single history policy for files, links, tree items, and search hits. |
| `src/lib/document-recovery-controller.ts` | 67 | 2,114 B | Serialized, bounded-latency recovery snapshots and shutdown draining. |
| `src/lib/document-revision.ts` | 99 | 3,810 B | Source/render revision tuple, mapping-source selection, and stale-map guards. |
| `src/lib/document-store.svelte.ts` | 121 | 3,929 B | Reactive tab and document store holding raw tab state, active tab, and navigation history. |
| `src/lib/document-surface.ts` | 117 | 4,827 B | Typed model and actions contracts between the shell and DocumentSurface. |
| `src/lib/document-tab-revision.ts` | 80 | 2,365 B | Pure tab transitions for source edits, render completion, snapshots, and visual history. |
| `src/lib/drawn-fences.ts` | 18 | 617 B | Which code block languages are drawn instead of shown as code. |
| `src/lib/drop-state.ts` | 61 | 2,376 B | Drag-to-open view state: parses the native count-only `drag-state` payload and decides the drop prompt text and tone. |
| `src/lib/emoji-completion.ts` | 49 | 2,104 B | Lazy emoji shortcode completion for the source editor. |
| `src/lib/fence.ts` | 82 | 3,316 B | Fenced-code context and body extraction helpers. |
| `src/lib/file-actions.svelte.ts` | 400 | 16,295 B | State and order of operations for file management, export and cloud dialogs. |
| `src/lib/find-state.svelte.ts` | 56 | 1,602 B | Find-in-document state derived from the authoritative source. |
| `src/lib/find.ts` | 154 | 6,507 B | Document Find matching and source-map projection to rendered IDs. |
| `src/lib/footnotes.ts` | 76 | 3,408 B | Restores footnote anchor ids and accessible names that sanitization drops from rendered footnotes. |
| `src/lib/formatting.ts` | 258 | 10,280 B | Source-range formatting actions and bounded text-edit results. |
| `src/lib/github-slug.ts` | 27 | 871 B | GitHub's heading anchor rules, matching the Rust anchorizer. |
| `src/lib/heading-collapse.ts` | 233 | 10,292 B | View-only heading section folding for the rendered article (never written to the file). |
| `src/lib/html-export.ts` | 212 | 10,926 B | Builds the self-contained web page export. |
| `src/lib/html-sub-spans.ts` | 271 | 10,711 B | Source-aware HTML sub-span extraction for mapped rendered content. |
| `src/lib/image-editor.ts` | 245 | 9,096 B | Source-preserving direct-image property parsing and safe layout serialization. |
| `src/lib/inert-media-html.ts` | 8 | 493 B | Deactivation of browser resource attributes before rendered HTML mounting. |
| `src/lib/insert-place.ts` | 79 | 3,774 B | Puts inserted blocks after the current block and inline Markdown at the caret when nothing is selected. |
| `src/lib/inserts.ts` | 346 | 14,774 B | Source-preserving Markdown insertion, image, heading, and block helpers. |
| `src/lib/invoke-error.ts` | 72 | 2,248 B | Typed normalization of Tauri invoke errors and scan-depth input. |
| `src/lib/ipc.ts` | 579 | 21,894 B | Typed frontend/native command wrappers and opaque grant/document boundaries. |
| `src/lib/keyed-list.ts` | 17 | 700 B | Collision-free keyed-each key builder for lists with repeating identities. |
| `src/lib/large-document-mount.ts` | 628 | 25,397 B | Time-sliced progressive mounting of trusted rendered HTML: first screenful at once, content-visibility chunk wrappers, sliced source-map attach, mount-progress signal. |
| `src/lib/latest-task-queue.ts` | 36 | 1,132 B | Single-flight latest-request queue with stale-key invalidation. |
| `src/lib/launch.ts` | 96 | 4,928 B | Opening animation and its hand-over to the first screen. |
| `src/lib/layout-policy-status.ts` | 62 | 2,254 B | Marks the status bar message as fresh for a few seconds when real news arrives so phones can show it as a transient snackbar. |
| `src/lib/layout-policy.svelte.ts` | 91 | 3,919 B | Reactive layout state that publishes the regular/compact/short layout kind on the document element. |
| `src/lib/layout-policy.ts` | 85 | 3,593 B | Pure rules that classify the viewport as regular, compact (portrait phone) or short (landscape phone). |
| `src/lib/library-manager.ts` | 216 | 9,428 B | What the library shows: places, order, headings and selection. |
| `src/lib/library.svelte.ts` | 113 | 3,960 B | Library state: pinned files, tree sort preferences and the reopen-last-folder switch, with native pin and reopen wrappers. |
| `src/lib/library.ts` | 335 | 13,208 B | Pure library logic: tree sorting, Quick Open item building, fuzzy matching and highlight runs, and recent/pinned grouping. |
| `src/lib/line-ending-coords.ts` | 135 | 4,785 B | CRLF/LF and UTF-16/UTF-8 coordinate conversion at the editor boundary. |
| `src/lib/link-editor.ts` | 131 | 4,474 B | Source-preserving direct, shared-reference, and constrained raw-HTML link property editing. |
| `src/lib/live-keys.ts` | 176 | 9,647 B | Enter, Tab, Backspace and list behaviour on the writing page as source edits. |
| `src/lib/live-preview.ts` | 573 | 28,711 B | CodeMirror extension that shows Markdown as a finished page while the source stays the document. |
| `src/lib/live-suggest.ts` | 71 | 3,474 B | Word, slash-command and emoji suggestions while writing, from the document itself. |
| `src/lib/live-table.ts` | 338 | 15,992 B | Editable table widget for the writing page; each cell edit is one source patch. |
| `src/lib/long-press.ts` | 21 | 1,170 B | Decides whether a long press belongs to the system or opens the app menu. |
| `src/lib/mapped-element-index.ts` | 92 | 3,857 B | Rendered-DOM element index and length/interval-sorted selection entries, built synchronously or in time slices. |
| `src/lib/markdown-profile.ts` | 33 | 1,345 B | Markdown profile and diagram capability policy. |
| `src/lib/markdown-tooltip.ts` | 35 | 1,724 B | Delayed accessible tooltip state and content helpers. |
| `src/lib/markdown-view-attachments.ts` | 469 | 21,099 B | Post-mount attachments for the rendered pane: anchors, lazy media, copy buttons, diagrams, delegated links. |
| `src/lib/markdown-view-decoration.ts` | 184 | 7,046 B | Rendered selection, hover, and mapped DOM decoration helpers. |
| `src/lib/markdown-view-dom.ts` | 288 | 11,280 B | Rendered DOM lookup, mapping, selection, and coordinate helpers. |
| `src/lib/markdown-view-rendered-selection.ts` | 605 | 30,546 B | Delegated rendered-pane pointer, focus, and selection bridge. |
| `src/lib/markdown-view-rich-content.ts` | 340 | 14,828 B | Lazy image, diagram, math, and rich-content enhancement. |
| `src/lib/media-asset-cache.ts` | 44 | 1,869 B | Bounded media reuse with coalesced requests and retryable failures. |
| `src/lib/media-preview.ts` | 46 | 1,132 B | Display-only media preview types and bounded zoom-step helpers. |
| `src/lib/media.ts` | 145 | 5,802 B | Validated local/direct/provider media insertion, embed normalization, and source-safe reference policy. |
| `src/lib/mermaid-runtime.ts` | 8 | 263 B | Lazy Mermaid runtime facade used by the optional renderer build. |
| `src/lib/paste.ts` | 227 | 9,260 B | Semantic clipboard/import conversion and safe Markdown normalization. |
| `src/lib/performance.ts` | 116 | 3,394 B | Opt-in low-overhead counters and timing spans without source/path recording. |
| `src/lib/places.svelte.ts` | 102 | 3,357 B | Backup and sync state: the list of places, live progress and actions. |
| `src/lib/places.ts` | 330 | 14,206 B | Backup and sync: typed calls, set-up checks and the wording of results. |
| `src/lib/print-page.ts` | 42 | 1,653 B | Puts the standalone page beside the app for the printer. |
| `src/lib/project-links.ts` | 9 | 348 B | Explicit HTTPS project, author, and Venmo links used by About/support actions. |
| `src/lib/radio-group.ts` | 17 | 855 B | Keyboard model (arrows, Home, End, wrap, RTL) shared by the Settings radio groups. |
| `src/lib/raw-view-position.ts` | 100 | 4,104 B | Carries the reading place across a phone Rendered/Raw switch as an authored source offset. |
| `src/lib/reader-keys.ts` | 132 | 5,896 B | Single-key reader shortcut table, text-entry guards, chord handling, and scroll targets. |
| `src/lib/reader-session.ts` | 715 | 28,156 B | Per-document reader controller: restores and saves reading position, folds, scroll-spy, progress, and in-document links. |
| `src/lib/reader-state.svelte.ts` | 89 | 3,275 B | Shared reactive reader state (progress, active heading, fold counts) and the shell-facing reader API. |
| `src/lib/reader-test-layout.ts` | 82 | 3,520 B | Test-only fake layout so jsdom can exercise scroll, position, and fold geometry. |
| `src/lib/reading-metrics.ts` | 148 | 5,473 B | CJK-aware reading-time estimate and progress formatting from Markdown source. |
| `src/lib/reading-options.ts` | 110 | 5,547 B | Reading-preference vocabulary, defaults, normalisation of untrusted values, and CSS-variable mapping. |
| `src/lib/reading-position.ts` | 258 | 10,722 B | Reading anchors (heading, block, offset) captured from and resolved against the rendered article. |
| `src/lib/reading-prefs.svelte.ts` | 181 | 6,090 B | Reading-preference store: applies --reader-* variables, persists natively, and mirrors for pre-paint. |
| `src/lib/reading-store.ts` | 174 | 6,294 B | Webview wrapper for the native reading-state store with a bounded browser fallback. |
| `src/lib/recent-documents.ts` | 106 | 4,549 B | Bounded recent-path normalization, recency ordering, and safe history removal. |
| `src/lib/reference-editor.ts` | 255 | 10,010 B | Shared Markdown reference-definition discovery and bounded occurrence/definition transactions. |
| `src/lib/relative-time.ts` | 18 | 952 B | Short last-opened wording for the library ("12 min ago", "yesterday"). |
| `src/lib/render-controller.ts` | 179 | 6,700 B | Render generations, latest-only coalescing, debounce, stale guards, snapshots, and recovery callbacks. |
| `src/lib/render-guard.ts` | 9 | 329 B | Pure source/generation equality guard for accepted render results. |
| `src/lib/rendered-find.ts` | 135 | 5,690 B | CSS Custom Highlight painting of Find matches inside the rendered article. |
| `src/lib/rendered-frame.ts` | 569 | 23,277 B | Decoder and fixture encoder for the binary MDRF rendered-output IPC frame (header JSON, raw HTML, columnar source map). |
| `src/lib/rendered-snapshot-cache.ts` | 121 | 4,556 B | Bounded reuse/restoration of already-produced rendered snapshots. |
| `src/lib/safe-image.ts` | 48 | 1,813 B | Safe image source and rendered-image policy helpers. |
| `src/lib/screen-rotation.svelte.ts` | 54 | 1,892 B | Screen rotation lock on phones. |
| `src/lib/selection-bridge.ts` | 58 | 2,107 B | Exact bidirectional rendered/source selection projection against current maps. |
| `src/lib/selection-highlight.ts` | 39 | 1,751 B | Non-mutating rendered text-range highlighting with safe fallback. |
| `src/lib/shell-selection.svelte.ts` | 51 | 2,073 B | Cross-pane selection state owned by the shell: source caret, hovered block, selected block. |
| `src/lib/slash.ts` | 237 | 11,662 B | Slash-command availability, parsing, and source insertion helpers. |
| `src/lib/source-completions.ts` | 309 | 11,238 B | Context-aware source completion contexts for commands, anchors, references, paths, fences, HTML, and words. |
| `src/lib/source-context.ts` | 121 | 4,991 B | Source-editor context target and map lookup helpers. |
| `src/lib/source-history.ts` | 61 | 2,238 B | Bounded source undo/redo history entries and append logic. |
| `src/lib/source-map.ts` | 1,205 | 50,474 B | Source-map range ownership, byte/character conversion, and mapped selection resolution. |
| `src/lib/source-patch.ts` | 131 | 4,824 B | Validated source-range patch application without whole-document reserialization. |
| `src/lib/source-selection-index.ts` | 306 | 11,818 B | Indexed source-map overlap queries for repeated selection projection. |
| `src/lib/source-sync.ts` | 73 | 2,629 B | CodeMirror change-range synchronization into authoritative source text. |
| `src/lib/source-viewport.ts` | 37 | 1,616 B | Registry of the mounted Raw editor scroll position (top source offset, reveal) for the shell. |
| `src/lib/span-table.ts` | 382 | 14,372 B | Typed-array span table with lazy MappedSpan materialisation and id/range/kind queries shared by packed and array-backed source maps. |
| `src/lib/spellcheck.ts` | 25 | 854 B | Local WebView spell-check attributes and bounded visual-editor exclusions. |
| `src/lib/split-link.svelte.ts` | 35 | 913 B | Persisted Link scrolling preference store (setting splitLinkScroll, default on). |
| `src/lib/split-scroll-link.ts` | 308 | 13,975 B | Split view linked scrolling: source-map anchored two-pane alignment with input ownership, echo guard, and end blending. |
| `src/lib/status-line.svelte.ts` | 53 | 1,472 B | Status-line message constants and sticky-message policy. |
| `src/lib/status-message.ts` | 44 | 2,204 B | Shared status-message semantics: tone classification and which messages deserve a visible toast (desktop toast; phone snackbar shares the chatter filter). |
| `src/lib/tab-history.ts` | 72 | 2,263 B | Pure back/forward tab-history removal and replacement. |
| `src/lib/table-edit.ts` | 339 | 13,769 B | Safe GFM table selection context and source-preserving table edits. |
| `src/lib/task-scheduler.ts` | 111 | 4,133 B | Task-yield primitive (scheduler.yield / postTask / MessageChannel) and time-budget slices for main-thread work. |
| `src/lib/templates.ts` | 291 | 4,826 B | Starter documents for common uses. |
| `src/lib/themes.ts` | 146 | 6,655 B | Theme catalogue (ids, labels, groups, legacy ids), applying a theme, and the theme-color meta. |
| `src/lib/toc.ts` | 119 | 4,423 B | Table-of-contents heading tree construction. |
| `src/lib/tour.ts` | 35 | 852 B | The sample document behind "See what a document can do". |
| `src/lib/types.ts` | 273 | 5,995 B | Shared frontend IPC, document, rendering, workspace, and diagnostics types. |
| `src/lib/updater.ts` | 226 | 7,653 B | Signed updater checks, retry-safe install lifecycle, readable notes, banner policy, and diagnostics. |
| `src/lib/view-labels.ts` | 29 | 1,173 B | User-facing names of the Rendered / Raw / Split view modes (one place to rename Raw back to Source). |
| `src/lib/view-mode.ts` | 35 | 1,152 B | Startup preference normalization, initial pane state, and active-mode visibility helpers. |
| `src/lib/view-state.svelte.ts` | 69 | 3,073 B | Reactive view-mode state with persisted startup preference. |
| `src/lib/visual-editor-contract.ts` | 75 | 2,086 B | Shared rendered-block capability vocabulary for editing, properties, movement, deletion, and source escape hatches. |
| `src/lib/window-title.ts` | 15 | 732 B | Native window title text: "Document title — Deltos Slate" with a leading bullet while unsaved. |

### Native Rust core

Rust owns filesystem, security, decoding, rendering, persistence, workspace indexing, and native integration. `store.rs` reexports the split store domains.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src-tauri/src/acceptance.rs` | 178 | 6,677 B | Native acceptance fixture setup and probe command boundary. |
| `src-tauri/src/asset_ops.rs` | 498 | 17,707 B | Native local/remote asset validation and filesystem operations. |
| `src-tauri/src/assistant.rs` | 1,000 | 33,371 B | Deferred assistant/provider boundary and local provider lifecycle types. |
| `src-tauri/src/bundle_export.rs` | 481 | 17,390 B | TextPack and standalone web page export: embeds images and rewrites only their destinations. |
| `src-tauri/src/cloud_folders.rs` | 261 | 8,740 B | Finds folders synced by cloud clients and recognises online-only files. |
| `src-tauri/src/convert.rs` | 223 | 7,170 B | Pure entry for converting documents of other apps to Markdown and pictures. |
| `src-tauri/src/convert/google.rs` | 496 | 18,219 B | Google links and stubs, and the allowlisted, bounded download. |
| `src-tauri/src/convert/model.rs` | 1,049 | 35,381 B | Shared document blocks, the Markdown writer, and notes about losses. |
| `src-tauri/src/convert/numfmt.rs` | 632 | 22,116 B | Spreadsheet number formats to displayed text. |
| `src-tauri/src/convert/odf.rs` | 641 | 24,145 B | OpenDocument text, slides and sheets. |
| `src-tauri/src/convert/package.rs` | 217 | 7,455 B | Bounded reading of zipped office files and their relationships. |
| `src-tauri/src/convert/sheets.rs` | 671 | 23,362 B | Excel workbooks and CSV/TSV as bounded tables. |
| `src-tauri/src/convert/slides.rs` | 385 | 13,476 B | PowerPoint presentations. |
| `src-tauri/src/convert/tests.rs` | 250 | 10,007 B | Whole-file and hostile-input tests of the converters. |
| `src-tauri/src/convert/text.rs` | 87 | 2,826 B | Text decoding, extensions and short file names. |
| `src-tauri/src/convert/word.rs` | 824 | 29,099 B | Word documents. |
| `src-tauri/src/convert/xml.rs` | 238 | 7,889 B | Small bounded XML tree; refuses a DOCTYPE. |
| `src-tauri/src/convert_commands.rs` | 868 | 31,755 B | Import commands: staged conversions, saving, Google download, cleanup. |
| `src-tauri/src/default_app.rs` | 456 | 14,814 B | Platform default-Markdown-application detection and registration helpers. |
| `src-tauri/src/display_path.rs` | 68 | 2,131 B | Human-facing path text: strips Windows verbatim prefixes for UI and shell integrations. |
| `src-tauri/src/document_lint.rs` | 41 | 1,657 B | Filesystem/reference linting independent from the expensive render path. |
| `src-tauri/src/document_preview.rs` | 251 | 7,797 B | Bounded title and first words of recent documents for the home screen. |
| `src-tauri/src/document_tags.rs` | 141 | 4,834 B | Tags of a document, from its front matter and its text. |
| `src-tauri/src/drag_open.rs` | 417 | 14,854 B | Drag-to-open: classifies dropped paths, sends the webview a path-free `drag-state`, and on drop issues one-use document/workspace grants (`drop-open`) while image drops keep the `asset-drop` flow. |
| `src-tauri/src/github_host_oracle.rs` | 123 | 4,201 B | GitHub README compatibility fixture/oracle implementation. |
| `src-tauri/src/legacy_data.rs` | 115 | 3,993 B | One-time copy of the data folder from before the app was renamed. |
| `src-tauri/src/lib.rs` | 438 | 18,188 B | Tauri builder, plugin order, menus, command registration, and app lifecycle. |
| `src-tauri/src/library_groups.rs` | 330 | 11,498 B | Document groups kept in .deltos/groups.json, including merging two copies. |
| `src-tauri/src/main.rs` | 6 | 190 B | Native process entry point delegating to the Tauri library. |
| `src-tauri/src/markdown.rs` | 2,348 | 87,439 B | Comrak rendering, sanitization, diagnostics, metadata, and render orchestration. |
| `src-tauri/src/markdown_incremental.rs` | 989 | 36,032 B | Incremental Markdown block-cache invalidation and partial render planning. |
| `src-tauri/src/markdown_source_map.rs` | 912 | 32,990 B | Source-map construction, byte ranges, mapped HTML metadata, and coordinate helpers. |
| `src-tauri/src/media_stream.rs` | 221 | 7,691 B | Document-owned opaque media grants and bounded native byte-range serving. |
| `src-tauri/src/mobile_chrome.rs` | 258 | 8,935 B | Android system chrome bridge: validates the page background colour and forwards it to the SystemChrome plugin (bar icon contrast, window colour, splash theme). |
| `src-tauri/src/mobile_files.rs` | 2,033 | 80,263 B | Android/iOS storage adapter: bounded import of picked URIs to private working copies, name sanitizing, Save As export and stale-import cleanup. |
| `src-tauri/src/mobile_intents.rs` | 412 | 16,429 B | Android Open-with and Share intake: validates intent batches, imports through mobile_files and queues documents for the webview. |
| `src-tauri/src/mobile_library.rs` | 274 | 9,564 B | Phone documents folder, recoverable delete, share sheet files and printing. |
| `src-tauri/src/model.rs` | 243 | 6,509 B | Shared native data models serialized across IPC. |
| `src-tauri/src/performance.rs` | 35 | 1,142 B | Opt-in native performance measurement commands. |
| `src-tauri/src/phase0_benchmark.rs` | 145 | 5,768 B | Native Phase 0 render/index benchmark harness. |
| `src-tauri/src/places/backend.rs` | 568 | 19,903 B | The storage trait, plus retry and upload through a temporary name. |
| `src-tauri/src/places/background.rs` | 231 | 8,392 B | Backups while the app is closed: which places are due, and the calls Android makes. |
| `src-tauri/src/places/commands.rs` | 1,124 | 37,176 B | Commands to connect, trust, browse, save, run and restore places; sessions live in Rust. |
| `src-tauri/src/places/engine.rs` | 1,349 | 46,310 B | Backup, two-way sync and restore: compares both sides with the base, asks before mass deletions. |
| `src-tauri/src/places/folder.rs` | 223 | 7,481 B | Backend for local, mounted and cloud-synced folders. |
| `src-tauri/src/places/ftp.rs` | 359 | 13,479 B | Backend for FTP and FTPS. |
| `src-tauri/src/places/gdrive.rs` | 702 | 24,682 B | Backend for Google Drive. |
| `src-tauri/src/places/google.rs` | 344 | 13,313 B | Signing in to Google: browser with PKCE on computers, Play services on Android. |
| `src-tauri/src/places/host.rs` | 195 | 6,813 B | The app side of a run: write locks, unsaved documents, earlier versions and trash. |
| `src-tauri/src/places/icloud.rs` | 131 | 4,342 B | Backend for the app folder in iCloud Drive (iPhone and iPad, never run). |
| `src-tauri/src/places/manifest.rs` | 295 | 10,166 B | SQLite store of places, their base state and last result. |
| `src-tauri/src/places/mod.rs` | 264 | 8,590 B | Places: backup and sync to user-owned storage; shared types and start-up. |
| `src-tauri/src/places/path.rs` | 302 | 9,814 B | Relative paths from untrusted servers, and which files are included. |
| `src-tauri/src/places/references.rs` | 128 | 4,505 B | Finds the pictures and media that documents use. |
| `src-tauri/src/places/run.rs` | 327 | 10,116 B | One run of a place with or without the app window, its progress and its result. |
| `src-tauri/src/places/scan.rs` | 308 | 10,332 B | Lists the documents folder with incremental hashes. |
| `src-tauri/src/places/schedule.rs` | 291 | 10,119 B | Starts runs after changes and on app start while the app is open. |
| `src-tauri/src/places/sftp.rs` | 453 | 16,406 B | Backend for SFTP with pinned host keys. |
| `src-tauri/src/places/smb.rs` | 353 | 12,532 B | Backend for Windows shares and Samba (SMB 2 and 3). |
| `src-tauri/src/places/test_drive.rs` | 252 | 9,277 B | A stand-in for the Google Drive API for the tests. |
| `src-tauri/src/places/test_servers.rs` | 1,033 | 33,999 B | In-process WebDAV, FTP(S) and SFTP servers for the tests. |
| `src-tauri/src/places/test_smb.rs` | 1,266 | 47,542 B | A small SMB server for the tests. |
| `src-tauri/src/places/tests.rs` | 1,442 | 49,118 B | Engine and backend tests against the in-process servers. |
| `src-tauri/src/places/tls.rs` | 172 | 6,002 B | Certificate checks with exact-fingerprint pinning. |
| `src-tauri/src/places/vault.rs` | 483 | 16,642 B | Passwords and keys in the system password store or the Android Keystore. |
| `src-tauri/src/places/webdav.rs` | 545 | 19,139 B | Backend for WebDAV, including Nextcloud address discovery. |
| `src-tauri/src/reading_state.rs` | 512 | 17,285 B | Rust-owned bounded LRU of per-document reading position, folded sections, and last-opened time, with validated atomic persistence. |
| `src-tauri/src/reference_validation.rs` | 119 | 4,415 B | Comrak proof of a shared reference definition before source-range editing. |
| `src-tauri/src/remote_tls.rs` | 61 | 2,341 B | TLS root policy for outbound HTTPS clients: bundled webpki roots on Android (the platform verifier needs a JVM handle), platform defaults elsewhere. |
| `src-tauri/src/render_frame.rs` | 1,126 | 43,165 B | Binary MDRF IPC frame encoder: raw HTML, packed sourcepos attributes, and the columnar varint source map returned by render commands. |
| `src-tauri/src/security.rs` | 351 | 12,723 B | Canonical path, grant, URL, asset, SVG, and capability security boundary. |
| `src-tauri/src/settings.rs` | 1,244 | 46,952 B | Rust-owned settings and recent-documents commands with fixed keys, schemas, size caps, and legacy-store migration. |
| `src-tauri/src/source_format.rs` | 306 | 10,060 B | Encoding, BOM, line-ending, final-newline, and atomic source-format preservation. |
| `src-tauri/src/store.rs` | 1,015 | 37,056 B | Save, conflict, watcher, atomic-write, lifecycle orchestration, and domain reexports. |
| `src-tauri/src/store_assets.rs` | 1,141 | 40,155 B | Asset resolution, staging, safe copy/link, and consolidation commands. |
| `src-tauri/src/store_documents.rs` | 821 | 27,703 B | Document open/read/render and document record/recovery helpers. |
| `src-tauri/src/store_files.rs` | 871 | 31,589 B | Workspace create, rename, move, duplicate, trash and reveal, with link updates. |
| `src-tauri/src/store_history.rs` | 330 | 11,027 B | Earlier versions: spaced snapshots per document, pruned by age and count, in app data. |
| `src-tauri/src/store_library.rs` | 329 | 11,547 B | Library listing, text matching and group commands. |
| `src-tauri/src/store_paths.rs` | 838 | 29,014 B | Native pickers, one-use path grants, and bounded import reads. |
| `src-tauri/src/store_recovery.rs` | 491 | 17,933 B | Recovery snapshot save, list, restore, and discard lifecycle. |
| `src-tauri/src/store_types.rs` | 448 | 15,075 B | Native shared state, identifiers, errors, grants, and initialization. |
| `src-tauri/src/store_workspace.rs` | 929 | 34,927 B | Workspace open/refresh, indexing, search, scan depth, and tree commands. |
| `src-tauri/src/textpack.rs` | 925 | 33,829 B | Bounded TextPack archive reading, private working copies and atomic pack writing. |
| `src-tauri/src/watch.rs` | 94 | 3,521 B | Trailing-edge debouncer that coalesces filesystem watcher event bursts into one action. |
| `src-tauri/src/workspace_scan.rs` | 1,100 | 40,973 B | Bounded workspace traversal and Markdown descendant tree construction. |

### Maintenance, build, and acceptance scripts

Use these scripts through the package commands documented in `README.md`; they are project-scoped and should preserve dry-run/apply boundaries.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `scripts/accessibility_audit.mjs` | 236 | 10,072 B | Static accessibility and capability audit used by verification. |
| `scripts/align-typescript.mjs` | 15 | 1,182 B | Keeps supported TypeScript package lines aligned with the Svelte toolchain. |
| `scripts/android-icons.mjs` | 244 | 11,203 B | Renders the Android launcher, adaptive and splash artwork from the canonical icon.png into src-tauri/mobile-android/res (--check verifies it is current). |
| `scripts/android-versions.mjs` | 424 | 20,784 B | Pins the Android Gradle, AGP, Kotlin and AndroidX versions and idempotently patches the generated Android project. |
| `scripts/app_lifecycle_browser.mjs` | 84 | 6,518 B | Runs the real browser lifecycle fixture for recovery, shutdown, preview, and save failure flows. |
| `scripts/architecture_inventory.mjs` | 691 | 63,905 B | Generates and checks this architecture file inventory from the current tree. |
| `scripts/build_app.mjs` | 117 | 5,185 B | Stages platform-specific portable and installable application artifacts. |
| `scripts/build_optional_renderers.mjs` | 49 | 1,755 B | Builds Mermaid and other optional renderer assets outside the startup graph. |
| `scripts/check-theme-contrast.mjs` | 261 | 11,522 B | WCAG 2.2 AA contrast gate over every theme in themes.css (AAA text for high-contrast themes). |
| `scripts/check-theme-parity.mjs` | 200 | 11,450 B | Cross-checks theme ids, labels, tokens, pre-paint script, Rust validation, docs and bundled fonts. |
| `scripts/convert_browser.mjs` | 141 | 8,305 B | Gate for opening documents of other apps (pnpm smoke:convert) on desktop and phone sizes. |
| `scripts/fidelity_browser.mjs` | 118 | 7,572 B | Checks how callouts, math, diagrams and tables look under the packaged style policy. |
| `scripts/files_browser.mjs` | 95 | 5,101 B | File management gate (pnpm smoke:files): templates, rename, trash, export and cloud folders with simulated IPC. |
| `scripts/fixtures/acceptance-video.webm.base64` | 1 | 833 B | Small checked-in media fixture used to exercise packaged local-video streaming. |
| `scripts/fixtures/app-review.html` | 3 | 332 B | Vite-served application review fixture shell for lifecycle and accessibility evidence. |
| `scripts/fixtures/app-review.ts` | 184 | 15,618 B | Simulated native bridge and real App shell fixture used by browser review gates. |
| `scripts/fixtures/fidelity.html` | 12 | 367 B | Vite-served page for the rendering fidelity gate. |
| `scripts/fixtures/fidelity.ts` | 31 | 1,887 B | Mounts MarkdownView and the diagram preview with renderer-shaped HTML for the fidelity gate. |
| `scripts/fixtures/large-doc.html` | 3 | 279 B | Browser fixture page: the real application opening a pre-rendered MDRF frame for mount profiling. |
| `scripts/fixtures/large-doc.ts` | 48 | 2,782 B | Simulated Tauri IPC serving a pre-rendered MDRF frame to the real application shell for mount profiling. |
| `scripts/fixtures/media-privacy-fixture.ts` | 28 | 1,167 B | Mounts MarkdownView with toggleable remote media for the privacy browser gate. |
| `scripts/fixtures/media-privacy.html` | 11 | 315 B | Vite-served page for the remote-media privacy browser gate. |
| `scripts/fixtures/mermaid-visual.html` | 86 | 2,000 B | Vite-served visual fixture page for inspecting the Mermaid Markdown rendering path. |
| `scripts/fixtures/mermaid-visual.ts` | 41 | 1,816 B | Loads the Mermaid Markdown fixture through the production rich-content renderer and asserts visible native SVG labels. |
| `scripts/fixtures/mobile-document-fixture.html` | 3 | 353 B | Browser entry page for the phone document-surface gate. |
| `scripts/fixtures/mobile-document-fixture.ts` | 274 | 18,900 B | Simulated-IPC fixture for the phone document-surface gate (reading, welcome, find, edit handles). |
| `scripts/fixtures/mobile-edit-fixture.html` | 3 | 346 B | Browser entry page for the phone editing gate. |
| `scripts/fixtures/mobile-edit-fixture.ts` | 200 | 12,831 B | Simulated-IPC fixture for the phone editing gate (formatting bar, sheets, reader focus, media preview). |
| `scripts/fixtures/mobile-landscape-fixture.html` | 3 | 351 B | Browser entry page for the phone-landscape layout gate. |
| `scripts/fixtures/mobile-landscape-fixture.ts` | 105 | 8,882 B | Simulated-IPC fixture (document, image, recents, welcome mode) for the phone-landscape layout gate. |
| `scripts/fixtures/mobile-portrait-fixture.html` | 3 | 351 B | Browser entry page for the phone-portrait layout gate. |
| `scripts/fixtures/mobile-portrait-fixture.ts` | 180 | 12,221 B | Simulated-IPC fixture for the phone-portrait layout gate. |
| `scripts/fixtures/reader-fixture.html` | 3 | 334 B | Browser entry page for the reader gate. |
| `scripts/fixtures/reader-fixture.ts` | 280 | 18,425 B | Simulated-IPC fixture for the reader gate (long document, reading-state store, footnotes, links). |
| `scripts/fixtures/split-fixture.html` | 3 | 279 B | Browser entry page for the Split view gate. |
| `scripts/fixtures/split-fixture.ts` | 66 | 4,089 B | Real-frame (Rust-rendered MDRF) fixture with simulated IPC and settings for the Split view gate. |
| `scripts/fixtures/split-probe.ts` | 42 | 2,253 B | In-page pane-position probe (source lines through the app source-map code) shared by the Split and landscape gates. |
| `scripts/full_upgrade.mjs` | 94 | 5,726 B | Runs the explicit reversible stable dependency/toolchain/CI upgrade workflow. |
| `scripts/generate_github_fixtures.mjs` | 12 | 416 B | Generates pinned GitHub README compatibility fixtures. |
| `scripts/github_host_oracle.mjs` | 35 | 1,257 B | Runs the GitHub-host fixture/oracle verification command. |
| `scripts/globals.d.ts` | 17 | 650 B | Ambient window globals read by browser acceptance scripts for script type-checking. |
| `scripts/lib/browser.mjs` | 48 | 1,871 B | Shared Vite dev server plus headless Chromium harness for the browser gates, bound to a free port. |
| `scripts/lib/mobile-shell-gate.mjs` | 452 | 42,770 B | Shared Playwright helpers for the phone shell gates (viewports, sheets, drawers, overflow metrics). |
| `scripts/lib/process.mjs` | 54 | 2,454 B | Shared shell-free process spawning with validated Windows pnpm/npm shim handling. |
| `scripts/lib/render-bridge.mjs` | 24 | 1,297 B | Runs the Rust renderer for browser gates, so fixtures show real rendered Markdown. |
| `scripts/lib/split-sample.mjs` | 49 | 2,060 B | Deterministic Markdown sample (marks, links, footnotes, lists, table, code) for the Split view gate. |
| `scripts/lib/target.mjs` | 49 | 1,959 B | Shared Rust target-triple parsing for build staging and native smoke checks. |
| `scripts/lib/updater-manifest.mjs` | 254 | 12,485 B | Pure updater release verification: asset/manifest structure and minisign Ed25519 signature checks. |
| `scripts/library_browser.mjs` | 157 | 9,237 B | Library screen gate with thousands of simulated documents. |
| `scripts/lint-scripts.mjs` | 39 | 1,445 B | Syntax-checks every project script with node --check without adding a dependency. |
| `scripts/measure_mount_tasks.mjs` | 306 | 19,561 B | Manual Chromium measurement of large-document open under CPU throttling: time to first block, completion, longest tasks, CPU-profile and trace attribution (not a gate). |
| `scripts/measure_render_frame.mjs` | 135 | 6,566 B | Manual Chromium measurement of rendered-frame decode, mount, and heap cost against the JSON-era payload (not a gate). |
| `scripts/media_privacy_browser.mjs` | 25 | 1,836 B | Real-browser initial-load and lazy-loading remote-media privacy regression gate. |
| `scripts/mobile_document_browser.mjs` | 847 | 61,650 B | Playwright gate for the phone document surface: reading metrics, welcome, find bar, block handles and desktop invariance. |
| `scripts/mobile_edit_browser.mjs` | 684 | 42,428 B | Playwright gate for the phone editing experience: docked formatting bar, command coverage, sheets, reader focus and media preview. |
| `scripts/mobile_landscape_browser.mjs` | 531 | 38,358 B | Playwright gate for the phone-landscape shell: chrome sizes, Split, drawers, insets, rotation round trip and desktop invariance. |
| `scripts/mobile_portrait_browser.mjs` | 456 | 27,482 B | Playwright gate for the phone-portrait shell: overflow, touch targets, single surface, drawers and desktop invariance. |
| `scripts/native_smoke.mjs` | 86 | 5,337 B | Runs native command and packaged-runtime smoke checks. |
| `scripts/normalize-workflow-comments.mjs` | 16 | 671 B | Normalizes workflow comments used by upgrade maintenance. |
| `scripts/optional_renderer_smoke.mjs` | 110 | 4,181 B | Verifies optional renderer assets produce bounded SVG output. |
| `scripts/packaged_acceptance.mjs` | 214 | 8,136 B | Launches the release binary and exercises real WebView acceptance flows. |
| `scripts/phase0_baseline.mjs` | 80 | 2,468 B | Runs Phase 0/1 frontend and native performance baseline probes. |
| `scripts/phone_library_browser.mjs` | 272 | 17,572 B | Phone documents, sharing and printing gate (pnpm smoke:phone) with simulated IPC. |
| `scripts/places_browser.mjs` | 183 | 11,340 B | Backup and sync gate: setting up, the result and removing, also above the keyboard. |
| `scripts/purge_build_environment.mjs` | 210 | 7,984 B | Safely purges project build output and optionally rebuilds within existing ranges. |
| `scripts/reader_browser.mjs` | 397 | 27,219 B | Reader gate: position memory, folds, scroll-spy, find, keys, and links at desktop and phone viewports. |
| `scripts/readme_media.mjs` | 201 | 11,699 B | Takes the README and guide pictures from the real app with made-up documents (pnpm docs:media). |
| `scripts/render_commit_benchmark.mjs` | 22 | 667 B | Runs the opt-in rendered DOM commit benchmark. |
| `scripts/renderer_budget.mjs` | 89 | 3,858 B | Enforces explicit size budgets for embedded optional renderer assets and lazy chunks. |
| `scripts/report-upgrade-limits.mjs` | 13 | 1,031 B | Reports unresolved upstream upgrade constraints and dependency limits. |
| `scripts/selection_acceptance.mjs` | 54 | 1,609 B | Runs source/render selection contract acceptance suites. |
| `scripts/split_browser.mjs` | 499 | 27,470 B | Split view gate (pnpm smoke:split): real mouse drags, two-way mirror, linked scroll accuracy, themes, CRLF. |
| `scripts/sync-rust-minimum.mjs` | 11 | 812 B | Synchronizes the Rust manifest minimum with the selected stable toolchain. |
| `scripts/uninstall_smoke.mjs` | 225 | 10,119 B | Verifies installer uninstall cleanup on supported package paths. |
| `scripts/update-pnpm.mjs` | 55 | 2,141 B | Updates the active pnpm installation and verifies the resolved stable command. |
| `scripts/update-wcagate.mjs` | 40 | 1,431 B | Keeps WCAGate on github:imyourboyroy/WCAGate with no commit or tag pin so installs follow latest upstream. |
| `scripts/updater_config_audit.mjs` | 141 | 8,664 B | Audits updater metadata, signatures, URLs, and release configuration. |
| `scripts/upgrade-plan.mjs` | 104 | 4,506 B | Builds the reviewed dependency/toolchain upgrade plan. |
| `scripts/upgrade-process.mjs` | 13 | 453 B | Executes one resumable upgrade process step. |
| `scripts/upgrade-snapshot.mjs` | 56 | 2,714 B | Creates/restores project metadata snapshots for upgrade rollback. |
| `scripts/verify-release-manifest.mjs` | 185 | 8,175 B | Verifies release assets and the draft or published updater latest.json, including minisign signatures, before and after publication. |
| `scripts/verify-toolchains.mjs` | 16 | 1,001 B | Checks Node, pnpm, Rust, Cargo, and required toolchain compatibility. |
| `scripts/verify_dependencies.mjs` | 48 | 2,066 B | Runs the project dependency, security, build, accessibility, and native gates. |
| `scripts/visual_acceptance.mjs` | 75 | 2,326 B | Runs curated visual-editor unit/integration acceptance suites. |
| `scripts/wcag_browser.mjs` | 24 | 1,052 B | Starts the review fixture and runs the WCAGate browser evidence gate. |
| `scripts/workflow-comments.mjs` | 5 | 235 B | Maintains stable comments and metadata in GitHub workflows. |
| `scripts/writing_browser.mjs` | 520 | 28,637 B | Writing gate: types, presses Enter, pastes, undoes, saves and restores on the real writing page. |

### Tests and benchmarks

Test filenames map directly to the production contract they exercise. Benchmark files are opt-in and do not run in the normal suite.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `scripts/accessibility_audit.test.mjs` | 56 | 2,229 B | Focused regression tests for accessibility audit. |
| `scripts/android-versions.test.mjs` | 203 | 14,267 B | Focused regression tests for android versions. |
| `scripts/architecture_inventory.test.mjs` | 86 | 3,767 B | Regression test for architecture inventory line-ending and local-file filtering behavior. |
| `scripts/check-theme-contrast.test.mjs` | 115 | 5,287 B | Focused regression tests for check theme contrast. |
| `scripts/check-theme-parity.test.mjs` | 110 | 5,301 B | Focused regression tests for check theme parity. |
| `scripts/lib/process.test.mjs` | 21 | 1,568 B | Focused regression tests for process. |
| `scripts/lib/target.test.mjs` | 44 | 2,137 B | Focused regression tests for target. |
| `scripts/lib/updater-manifest.test.mjs` | 152 | 8,051 B | Focused regression tests for updater manifest. |
| `scripts/upgrade.test.mjs` | 126 | 7,948 B | Focused regression tests for upgrade. |
| `src/App.test.ts` | 106 | 4,926 B | Focused regression tests for App. |
| `src/components/AppMenuDrawer.test.ts` | 166 | 8,064 B | Focused regression tests for AppMenuDrawer. |
| `src/components/AppToolbar.test.ts` | 107 | 7,406 B | Focused regression tests for AppToolbar. |
| `src/components/BottomSheet.test.ts` | 29 | 1,213 B | Focused regression tests for BottomSheet. |
| `src/components/CommandPalette.test.ts` | 71 | 3,839 B | Focused regression tests for CommandPalette. |
| `src/components/ContextMenu.test.ts` | 106 | 4,007 B | Focused regression tests for ContextMenu. |
| `src/components/Dialog.test.ts` | 93 | 4,276 B | Focused regression tests for Dialog. |
| `src/components/DialogHeader.test.ts` | 22 | 1,122 B | Focused regression tests for DialogHeader. |
| `src/components/DocumentLoading.test.ts` | 24 | 1,137 B | Focused regression tests for DocumentLoading. |
| `src/components/DocumentSurface.test.ts` | 291 | 16,518 B | Focused regression tests for DocumentSurface. |
| `src/components/DocumentSwitcherSheet.test.ts` | 63 | 2,714 B | Focused regression tests for DocumentSwitcherSheet. |
| `src/components/DocumentTabs.test.ts` | 99 | 4,676 B | Focused regression tests for DocumentTabs. |
| `src/components/DropOverlay.test.ts` | 25 | 1,223 B | Focused regression tests for DropOverlay. |
| `src/components/EditorRibbon.test.ts` | 406 | 20,190 B | Focused regression tests for EditorRibbon. |
| `src/components/EmptyState.test.ts` | 22 | 1,337 B | Focused regression tests for EmptyState. |
| `src/components/ExternalLinkConfirm.test.ts` | 17 | 1,040 B | Focused regression tests for ExternalLinkConfirm. |
| `src/components/FileTree.test.ts` | 108 | 5,480 B | Focused regression tests for FileTree. |
| `src/components/HomeScreen.test.ts` | 45 | 2,486 B | Focused regression tests for HomeScreen. |
| `src/components/InspectorSidebar.test.ts` | 124 | 5,244 B | Focused regression tests for InspectorSidebar. |
| `src/components/MarkdownEditor.test.ts` | 45 | 2,929 B | Focused regression tests for MarkdownEditor. |
| `src/components/MarkdownView.test.ts` | 515 | 18,946 B | Focused regression tests for MarkdownView. |
| `src/components/MediaPreview.test.ts` | 103 | 5,151 B | Focused regression tests for MediaPreview. |
| `src/components/OutlineList.test.ts` | 64 | 3,151 B | Focused regression tests for OutlineList. |
| `src/components/OutlineSheet.test.ts` | 43 | 1,818 B | Focused regression tests for OutlineSheet. |
| `src/components/PlacesPanel.test.ts` | 232 | 12,779 B | Focused regression tests for PlacesPanel. |
| `src/components/QuickOpen.test.ts` | 116 | 5,997 B | Focused regression tests for QuickOpen. |
| `src/components/ReaderFullscreenBar.test.ts` | 84 | 4,059 B | Focused regression tests for ReaderFullscreenBar. |
| `src/components/ReaderShortcuts.test.ts` | 19 | 1,103 B | Focused regression tests for ReaderShortcuts. |
| `src/components/ReadingQuickControls.test.ts` | 35 | 1,790 B | Focused regression tests for ReadingQuickControls. |
| `src/components/RecentDocuments.test.ts` | 100 | 4,834 B | Focused regression tests for RecentDocuments. |
| `src/components/SettingsModal.test.ts` | 162 | 8,174 B | Focused regression tests for SettingsModal. |
| `src/components/Toast.test.ts` | 35 | 1,888 B | Focused regression tests for Toast. |
| `src/components/WorkspaceSidebar.test.ts` | 112 | 6,035 B | Focused regression tests for WorkspaceSidebar. |
| `src/lib/acceptance-bridge.test.ts` | 96 | 3,611 B | Focused regression tests for acceptance bridge. |
| `src/lib/acceptance-selection.test.ts` | 53 | 2,241 B | Focused regression tests for acceptance selection. |
| `src/lib/android-chrome.test.ts` | 73 | 3,106 B | Focused regression tests for android chrome. |
| `src/lib/app-dialogs.svelte.test.ts` | 39 | 1,455 B | Focused regression tests for app dialogs.svelte. |
| `src/lib/app-dom.test.ts` | 64 | 2,682 B | Focused regression tests for app dom. |
| `src/lib/app-platform.test.ts` | 28 | 1,382 B | Focused regression tests for app platform. |
| `src/lib/app-settings-native.test.ts` | 80 | 2,958 B | Focused regression tests for app settings native. |
| `src/lib/app-settings.svelte.test.ts` | 101 | 4,855 B | Focused regression tests for app settings.svelte. |
| `src/lib/app-settings.test.ts` | 53 | 1,841 B | Focused regression tests for app settings. |
| `src/lib/app-startup.test.ts` | 215 | 9,437 B | Focused regression tests for app startup. |
| `src/lib/app-updater.test.ts` | 162 | 6,654 B | Focused regression tests for app updater. |
| `src/lib/app-utils.test.ts` | 52 | 2,538 B | Focused regression tests for app utils. |
| `src/lib/asset-drop.test.ts` | 34 | 966 B | Focused regression tests for asset drop. |
| `src/lib/asset-path.test.ts` | 28 | 1,214 B | Focused regression tests for asset path. |
| `src/lib/assistant-settings.test.ts` | 22 | 776 B | Focused regression tests for assistant settings. |
| `src/lib/autosave.test.ts` | 61 | 2,226 B | Focused regression tests for autosave. |
| `src/lib/back-guard.test.ts` | 135 | 4,873 B | Focused regression tests for back guard. |
| `src/lib/backlinks.test.ts` | 98 | 4,079 B | Focused regression tests for backlinks. |
| `src/lib/block-move.test.ts` | 186 | 7,310 B | Focused regression tests for block move. |
| `src/lib/block-selection.test.ts` | 30 | 1,445 B | Focused regression tests for block selection. |
| `src/lib/browser-settings.test.ts` | 26 | 881 B | Focused regression tests for browser settings. |
| `src/lib/caret-reveal.test.ts` | 19 | 735 B | Focused regression tests for caret reveal. |
| `src/lib/code-highlight.test.ts` | 26 | 1,186 B | Focused regression tests for code highlight. |
| `src/lib/command-registry.test.ts` | 110 | 5,377 B | Focused regression tests for command registry. |
| `src/lib/compatibility.test.ts` | 27 | 1,442 B | Focused regression tests for compatibility. |
| `src/lib/context-copy.test.ts` | 33 | 1,076 B | Focused regression tests for context copy. |
| `src/lib/convert/flow.test.ts` | 139 | 7,455 B | Focused regression tests for flow. |
| `src/lib/convert/html.test.ts` | 52 | 2,763 B | Focused regression tests for html. |
| `src/lib/cooperative.test.ts` | 103 | 3,519 B | Focused regression tests for cooperative. |
| `src/lib/csp-nonce.test.ts` | 24 | 1,097 B | Focused regression tests for csp nonce. |
| `src/lib/data-fences.test.ts` | 46 | 2,661 B | Focused regression tests for data fences. |
| `src/lib/deferred-metrics.test.ts` | 43 | 1,959 B | Focused regression tests for deferred metrics. |
| `src/lib/dialog-stack.test.ts` | 89 | 3,077 B | Focused regression tests for dialog stack. |
| `src/lib/document-diagnostics.test.ts` | 108 | 5,278 B | Focused regression tests for document diagnostics. |
| `src/lib/document-loading-controller.test.ts` | 108 | 4,161 B | Focused regression tests for document loading controller. |
| `src/lib/document-metrics.test.ts` | 58 | 1,981 B | Focused regression tests for document metrics. |
| `src/lib/document-opener.test.ts` | 139 | 6,681 B | Focused regression tests for document opener. |
| `src/lib/document-recovery-controller.test.ts` | 36 | 1,898 B | Focused regression tests for document recovery controller. |
| `src/lib/document-revision.test.ts` | 73 | 2,304 B | Focused regression tests for document revision. |
| `src/lib/document-store.test.ts` | 97 | 3,365 B | Focused regression tests for document store. |
| `src/lib/document-tab-revision.test.ts` | 87 | 2,497 B | Focused regression tests for document tab revision. |
| `src/lib/drop-state.test.ts` | 36 | 1,884 B | Focused regression tests for drop state. |
| `src/lib/emoji-completion.test.ts` | 19 | 887 B | Focused regression tests for emoji completion. |
| `src/lib/fence.test.ts` | 34 | 1,503 B | Focused regression tests for fence. |
| `src/lib/file-actions.test.ts` | 155 | 9,455 B | Focused regression tests for file actions. |
| `src/lib/find-state.test.ts` | 71 | 2,128 B | Focused regression tests for find state. |
| `src/lib/find.test.ts` | 124 | 5,268 B | Focused regression tests for find. |
| `src/lib/footnotes.test.ts` | 49 | 2,375 B | Focused regression tests for footnotes. |
| `src/lib/formatting.test.ts` | 83 | 4,303 B | Focused regression tests for formatting. |
| `src/lib/heading-collapse.test.ts` | 113 | 4,736 B | Focused regression tests for heading collapse. |
| `src/lib/html-export.test.ts` | 61 | 3,313 B | Focused regression tests for html export. |
| `src/lib/html-sub-spans.test.ts` | 130 | 5,288 B | Focused regression tests for html sub spans. |
| `src/lib/image-editor.test.ts` | 93 | 4,874 B | Focused regression tests for image editor. |
| `src/lib/inert-media-html.test.ts` | 10 | 768 B | Focused regression tests for inert media html. |
| `src/lib/insert-place.test.ts` | 35 | 2,050 B | Focused regression tests for insert place. |
| `src/lib/inserts.test.ts` | 149 | 7,437 B | Focused regression tests for inserts. |
| `src/lib/invoke-error.test.ts` | 49 | 1,470 B | Focused regression tests for invoke error. |
| `src/lib/ipc.test.ts` | 103 | 4,728 B | Focused regression tests for ipc. |
| `src/lib/keyed-list.test.ts` | 15 | 585 B | Focused regression tests for keyed list. |
| `src/lib/large-document-mount.test.ts` | 461 | 18,389 B | Focused regression tests for large document mount. |
| `src/lib/latest-task-queue.test.ts` | 46 | 1,840 B | Focused regression tests for latest task queue. |
| `src/lib/launch.test.ts` | 44 | 1,760 B | Focused regression tests for launch. |
| `src/lib/layout-policy-status.test.ts` | 72 | 2,695 B | Tests that status echoes stay quiet, real messages become fresh, and the fresh marker expires. |
| `src/lib/layout-policy.test.ts` | 77 | 4,009 B | Focused regression tests for layout policy. |
| `src/lib/library-manager.test.ts` | 93 | 5,585 B | Focused regression tests for library manager. |
| `src/lib/library.svelte.test.ts` | 74 | 3,669 B | Focused regression tests for library.svelte. |
| `src/lib/library.test.ts` | 164 | 7,878 B | Focused regression tests for library. |
| `src/lib/line-ending-coords.codemirror.test.ts` | 35 | 1,282 B | Focused regression tests for line ending coords.codemirror. |
| `src/lib/line-ending-coords.test.ts` | 123 | 5,324 B | Focused regression tests for line ending coords. |
| `src/lib/link-editor.test.ts` | 46 | 2,083 B | Focused regression tests for link editor. |
| `src/lib/live-editor.test.ts` | 148 | 6,811 B | Focused regression tests for live editor. |
| `src/lib/long-press.test.ts` | 29 | 1,333 B | Focused regression tests for long press. |
| `src/lib/markdown-profile.test.ts` | 19 | 1,105 B | Focused regression tests for markdown profile. |
| `src/lib/markdown-tooltip.test.ts` | 21 | 1,062 B | Focused regression tests for markdown tooltip. |
| `src/lib/markdown-view-attachments.test.ts` | 137 | 6,222 B | Focused regression tests for markdown view attachments. |
| `src/lib/markdown-view-decoration.test.ts` | 53 | 2,131 B | Focused regression tests for markdown view decoration. |
| `src/lib/markdown-view-dom.test.ts` | 24 | 890 B | Focused regression tests for markdown view dom. |
| `src/lib/markdown-view-mermaid-theme.test.ts` | 85 | 3,679 B | Focused regression tests for markdown view mermaid theme. |
| `src/lib/markdown-view-rich-content.test.ts` | 56 | 2,376 B | Focused regression tests for markdown view rich content. |
| `src/lib/media-asset-cache.test.ts` | 32 | 1,898 B | Focused regression tests for media asset cache. |
| `src/lib/media.test.ts` | 39 | 2,067 B | Focused regression tests for media. |
| `src/lib/paste.test.ts` | 87 | 3,627 B | Focused regression tests for paste. |
| `src/lib/phase0-performance.test.ts` | 108 | 3,792 B | Focused regression tests for phase0 performance. |
| `src/lib/phase0-selection-contract.test.ts` | 105 | 4,962 B | Focused regression tests for phase0 selection contract. |
| `src/lib/places.test.ts` | 124 | 6,909 B | Focused regression tests for places. |
| `src/lib/project-links.test.ts` | 11 | 567 B | Focused regression tests for project links. |
| `src/lib/radio-group.test.ts` | 25 | 1,011 B | Focused regression tests for radio group. |
| `src/lib/raw-view-position.test.ts` | 39 | 1,439 B | Focused regression tests for raw view position. |
| `src/lib/reader-keys.test.ts` | 91 | 5,300 B | Focused regression tests for reader keys. |
| `src/lib/reader-session.test.ts` | 391 | 16,697 B | Focused regression tests for reader session. |
| `src/lib/reader-state.test.ts` | 54 | 1,960 B | Focused regression tests for reader state. |
| `src/lib/reading-metrics.test.ts` | 73 | 3,475 B | Focused regression tests for reading metrics. |
| `src/lib/reading-position.test.ts` | 99 | 4,546 B | Focused regression tests for reading position. |
| `src/lib/reading-prefs.test.ts` | 126 | 5,223 B | Focused regression tests for reading prefs. |
| `src/lib/reading-store.test.ts` | 101 | 4,507 B | Focused regression tests for reading store. |
| `src/lib/recent-documents.test.ts` | 91 | 4,665 B | Focused regression tests for recent documents. |
| `src/lib/reference-editor.test.ts` | 87 | 3,913 B | Focused regression tests for reference editor. |
| `src/lib/relative-time.test.ts` | 24 | 985 B | Focused regression tests for relative time. |
| `src/lib/render-controller.test.ts` | 130 | 4,817 B | Focused regression tests for render controller. |
| `src/lib/render-guard.test.ts` | 10 | 425 B | Focused regression tests for render guard. |
| `src/lib/rendered-find.test.ts` | 97 | 4,102 B | Focused regression tests for rendered find. |
| `src/lib/rendered-frame.test.ts` | 221 | 10,987 B | Focused regression tests for rendered frame. |
| `src/lib/rendered-snapshot-cache.test.ts` | 98 | 3,820 B | Focused regression tests for rendered snapshot cache. |
| `src/lib/safe-image.test.ts` | 42 | 1,691 B | Focused regression tests for safe image. |
| `src/lib/selection-bridge.test.ts` | 74 | 2,427 B | Focused regression tests for selection bridge. |
| `src/lib/selection-highlight.test.ts` | 51 | 2,338 B | Focused regression tests for selection highlight. |
| `src/lib/shell-selection.test.ts` | 36 | 1,526 B | Focused regression tests for shell selection. |
| `src/lib/slash.test.ts` | 113 | 5,833 B | Focused regression tests for slash. |
| `src/lib/sliced-pipeline.test.ts` | 150 | 7,358 B | Focused regression tests for sliced pipeline. |
| `src/lib/source-completions.test.ts` | 60 | 2,746 B | Focused regression tests for source completions. |
| `src/lib/source-context.test.ts` | 57 | 2,700 B | Focused regression tests for source context. |
| `src/lib/source-history.test.ts` | 54 | 2,718 B | Focused regression tests for source history. |
| `src/lib/source-map.test.ts` | 541 | 26,541 B | Focused regression tests for source map. |
| `src/lib/source-patch.test.ts` | 96 | 3,092 B | Focused regression tests for source patch. |
| `src/lib/source-selection-index.test.ts` | 94 | 4,259 B | Focused regression tests for source selection index. |
| `src/lib/source-sync.test.ts` | 49 | 1,653 B | Focused regression tests for source sync. |
| `src/lib/source-viewport.test.ts` | 33 | 1,201 B | Focused regression tests for source viewport. |
| `src/lib/spellcheck.test.ts` | 27 | 917 B | Focused regression tests for spellcheck. |
| `src/lib/split-link.svelte.test.ts` | 47 | 1,739 B | Focused regression tests for split link.svelte. |
| `src/lib/split-scroll-link.test.ts` | 234 | 9,509 B | Focused tests for Split view linked scrolling (anchoring, ownership, echo, toggle, geometry changes). |
| `src/lib/status-line.test.ts` | 50 | 1,829 B | Focused regression tests for status line. |
| `src/lib/status-message.test.ts` | 30 | 1,565 B | Focused regression tests for status message. |
| `src/lib/tab-history.test.ts` | 70 | 2,667 B | Focused regression tests for tab history. |
| `src/lib/table-edit.test.ts` | 92 | 4,938 B | Focused regression tests for table edit. |
| `src/lib/task-scheduler.test.ts` | 101 | 3,628 B | Focused regression tests for task scheduler. |
| `src/lib/templates.test.ts` | 21 | 928 B | Focused regression tests for templates. |
| `src/lib/themes.test.ts` | 85 | 3,653 B | Focused regression tests for themes. |
| `src/lib/toc.test.ts` | 34 | 1,737 B | Focused regression tests for toc. |
| `src/lib/types.test.ts` | 9 | 290 B | Focused regression tests for types. |
| `src/lib/updater.test.ts` | 173 | 7,367 B | Focused regression tests for updater. |
| `src/lib/view-labels.test.ts` | 10 | 433 B | Focused regression tests for view labels. |
| `src/lib/view-mode.test.ts` | 45 | 1,524 B | Focused regression tests for view mode. |
| `src/lib/view-state.test.ts` | 80 | 3,454 B | Focused regression tests for view state. |
| `src/lib/visual-editor-contract.test.ts` | 54 | 1,599 B | Focused regression tests for visual editor contract. |
| `src/lib/window-title.test.ts` | 22 | 869 B | Focused regression tests for window title. |

### Configuration, workflows, and project documents

These files define toolchains, dependency graphs, packaging, permissions, CI, and the human-facing project contract.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `.github/workflows/ci.yml` | 195 | 6,022 B | Quality, security, cross-platform build, and test automation. |
| `.github/workflows/release.yml` | 459 | 22,020 B | Signed six-family release build, publication, and post-publication verification. |
| `.gitignore` | 85 | 1,061 B | Generated output, local credentials, runtime state, and continuity-file boundaries. |
| `DOCS.md` | 206 | 9,230 B | Guide for people who use the app: documents, writing, library, backup, phone, shortcuts. |
| `IMPLEMENTATION_STATUS.md` | 1,204 | 87,503 B | Current implementation checkpoint and evidence summary. |
| `LICENSE` | 21 | 1,082 B | MIT license text. |
| `README.md` | 225 | 15,948 B | Published user/developer guide for installation, usage, commands, releases, and limitations. |
| `SECURITY.md` | 125 | 7,808 B | Security model, audit findings, upstream advisories, and unresolved platform boundaries. |
| `docs/PHASE-0-PERFORMANCE.md` | 137 | 6,049 B | Phase 0 performance matrix, baseline, budgets, and evidence limits. |
| `docs/PHASE-1-PERFORMANCE.md` | 139 | 7,889 B | Phase 1 optimization results, deltas, and remaining packaged gates. |
| `mobile_todo.md` | 143 | 8,760 B | Android/mobile product contract, workstreams, non-goals, and acceptance gates. |
| `package.json` | 149 | 6,430 B | Frontend package metadata, dependency versions, and maintenance/build scripts. |
| `pnpm-lock.yaml` | 4,329 | 143,266 B | Resolved JavaScript dependency graph. |
| `pnpm-workspace.yaml` | 9 | 466 B | pnpm workspace and build-approval configuration. |
| `rust-toolchain.toml` | 6 | 235 B | Stable Rust channel and rustfmt/Clippy component selection. |
| `src-tauri/Cargo.lock` | 7,390 | 174,934 B | Resolved Rust dependency graph. |
| `src-tauri/Cargo.toml` | 159 | 6,520 B | Rust package metadata, compiler floor, Tauri dependencies, and native features. |
| `src-tauri/capabilities/default.json` | 23 | 565 B | Explicit webview permissions and command capabilities. |
| `src-tauri/tauri.conf.json` | 136 | 4,604 B | Default Tauri window, bundle, CSP, file association, and updater configuration. |
| `src-tauri/tauri.release.conf.json` | 6 | 107 B | Release-only signing and updater overlay configuration. |
| `tsconfig.json` | 24 | 697 B | TypeScript compiler configuration for Svelte and native-aligned types. |
| `vite.config.ts` | 76 | 2,621 B | Vite/Rolldown entry, lazy chunk, alias, and production build configuration. |
| `vitest.config.ts` | 29 | 949 B | Vitest environment, pooling, timeout, and test-discovery configuration. |

### Inventory maintenance

- Run `pnpm architecture:check` in verification to fail when a maintained file is missing from, or extra in, this inventory or when a summary drifts.
- Run `pnpm architecture:refresh` after adding, removing, or renaming a maintained file, or when the recorded line/byte counts should be refreshed.
- Add a curated summary to `scripts/architecture_inventory.mjs` when a new maintained file is introduced; do not accept an opaque fallback summary.
<!-- END GENERATED FILE INVENTORY -->

## Current architecture checkpoint

As of 2026-09-24, the native store domains and the frontend shell contracts,
snapshot cache, selection bridge, and render controller are separated. The
remaining large frontend surface is the stateful shell orchestration itself.
The next extraction should be chosen from a callback-bounded lifecycle domain
only after preserving the packaged bidirectional-selection and render-latency
evidence. The current local packaged acceptance is Windows x64-specific and
passes all 19 checks, including offline Mermaid SVG loading, source/render
selection, visual editing, drag/delete, save/reload, and IME composition. Three
normal-package runs measured synthetic split latency at 138.8–143.4 ms against
the 150 ms budget. Incremental commit tokens are consumed by their owning DOM
revision, preventing stale patch retries on subsequent renders. The same
packaged gate is required in the Windows x64 CI and release lanes. This does
not certify target-OS input timing, accessibility, signing, or live updater
installation.
