# Markdown Desktop architecture

This document is the durable architecture reference for Markdown Desktop. It
describes stable ownership and data-flow boundaries; the source code, tests,
`README.md`, and `AGENTS.md` remain authoritative when this document is stale.
Operational commands and release rules belong in `AGENTS.md` and `README.md`.

## System shape

Markdown Desktop is a viewer-first Tauri application with a Svelte webview and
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
- selection, hover, Find, visual-draft, conflict, recovery, and history state;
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
  error state, `WelcomeScreen.svelte` is the desktop first impression, and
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
  "Document title — Markdown Desktop" (a leading bullet while unsaved) and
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
- `source-map.ts`, `line-ending-coords.ts`, `source-patch.ts`, and the visual
  editing helpers keep source coordinates, UTF-8/UTF-16 conversion, and
  bounded edits explicit and testable.
- `visual-text-transaction.ts` converts one contiguous visible-text change
  into a bounded Markdown-body transaction. Ordinary rendered typing uses the
  current source projection to preserve heading/list markers, inline marks,
  link destinations, entities, line endings, and untouched source bytes; it
  never serializes the rendered DOM back into a replacement document. The DOM
  is an input/projection surface only. Hard breaks, checkbox-state edits, and
  delimiter changes remain explicit conservative serializer fallbacks;
  ambiguous mappings are rejected and kept source-assisted.
- `rich-visual-edit.ts` is therefore a bounded fallback for the small set of
  DOM structures whose visible text alone cannot express the source edit. It
  is not the ordinary typing path and must remain scoped to one mapped block.
- `visual-editor-contract.ts` is the shared capability vocabulary for rendered
  text editing, property editing, movement, deletion, and source reveal. The
  ribbon, block controls, and source-only affordances must use this contract
  instead of independently guessing from a map kind.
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
  recovery logic. In the UI it is an **imported copy**; the TypeScript predicate
  is `isPrivateImportPath(path)` and `recentDocumentSummary(path)` yields the
  `{ name, detail }` pair for Recent lists (detail is "Imported copy" or the
  parent folder name, never a raw path).
- **Android Open Markdown picker.** `tauri-plugin-dialog` maps filter extensions
  to MIME types with `MimeTypeMap`, drops the unknown ones and falls back to
  `*/*`, so on Android its `Markdown` filter listed every file. `choose_file`
  therefore routes Android + `ImportKind::Markdown` open to
  `mobile_intents::pick_markdown_document`, which calls the in-repo Kotlin plugin
  command `pickMarkdown`: `ACTION_OPEN_DOCUMENT` + `CATEGORY_OPENABLE`, type
  `*/*` with `EXTRA_MIME_TYPES` = `text/markdown`, `text/x-markdown`,
  `text/plain`, `application/octet-stream`. Because the last two admit other
  files, Rust checks the provider display name (`require_markdown_display_name`:
  Markdown extension, non-empty stem, no separators/control characters) before
  opening the URI, and refuses with "Only Markdown files (.md, .markdown,
  .mdown, .mkdown) can be opened."; nothing is staged on refusal. Accepted URIs
  use the unchanged import flow (one-use grant, `stage_or_reuse_import` dedupe).
  The command is called only from Rust, so no capability changes. Save As,
  asset/HTML/Word imports and iOS still use the dialog plugin.
- **Save As is an export.** `pick_save_path` stages a private target and keeps
  the destination URI in `PendingExports` (bounded, oldest evicted);
  `save_document_as` writes the bytes to the URI and to the private copy, then
  opens the private copy. Phone UI should therefore say "Export a copy". After
  an export the tab points at the private copy (named like the exported file);
  ordinary Save updates only that copy.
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
  (the Raw view could not scroll on a device).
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

Inventory totals: 528 files / 99,502 lines / 4,307,669 B. Runtime (excluding this generator): 332 files / 69,045 lines / 3,058,461 B. Tests/benchmarks: 173 files / 16,855 lines / 737,795 B.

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
| `src/App.svelte` | 4,187 | 180,984 B | Stateful shell authority for tabs, modes, selection, lifecycle, commands, conflicts, recovery, and UI orchestration. |
| `src-tauri/src/markdown.rs` | 2,140 | 83,046 B | Comrak rendering, sanitization, diagnostics, metadata, and render orchestration. |
| `src/components/MarkdownView.svelte` | 1,459 | 63,150 B | Rendered Markdown DOM, mapped selection, visual editing, drag/drop, and rich-content enhancement lifecycle. |
| `src-tauri/src/mobile_files.rs` | 1,594 | 62,423 B | Android/iOS storage adapter: bounded import of picked URIs to private working copies, name sanitizing, Save As export and stale-import cleanup. |
| `src/components/EditorRibbon.svelte` | 985 | 56,266 B | Editing ribbon actions for formatting, insertion, block movement, and review controls. |
| `scripts/mobile_document_browser.mjs` | 826 | 56,111 B | Playwright gate for the phone document surface: reading metrics, welcome, find bar, block handles and desktop invariance. |
| `src/styles/app-shell.css` | 567 | 53,774 B | Application shell layout, panes, toolbar, tabs, dialogs, menus, and shared visual tokens. |
| `src/lib/source-map.ts` | 1,153 | 48,343 B | Source-map range ownership, byte/character conversion, and mapped selection resolution. |
| `src-tauri/src/settings.rs` | 1,237 | 46,665 B | Rust-owned settings and recent-documents commands with fixed keys, schemas, size caps, and legacy-store migration. |
| `src-tauri/src/render_frame.rs` | 1,126 | 43,165 B | Binary MDRF IPC frame encoder: raw HTML, packed sourcepos attributes, and the columnar varint source map returned by render commands. |
| `scripts/lib/mobile-shell-gate.mjs` | 428 | 41,003 B | Shared Playwright helpers for the phone shell gates (viewports, sheets, drawers, overflow metrics). |
| `src-tauri/src/store_assets.rs` | 1,128 | 39,724 B | Asset resolution, staging, safe copy/link, and consolidation commands. |

### Frontend UI, components, and styles

Start with `App.svelte` for state ownership, then move to the focused component or stylesheet named by the behavior under investigation.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src/App.svelte` | 4,187 | 180,984 B | Stateful shell authority for tabs, modes, selection, lifecycle, commands, conflicts, recovery, and UI orchestration. |
| `src/components/AppDialogs.svelte` | 193 | 13,245 B | Application dialogs (settings, about, conflict, recovery, update) composed from the shared Dialog component. |
| `src/components/AppMenuDrawer.svelte` | 238 | 12,540 B | Phone app menu: left-edge drawer opened by the hamburger (open, reading/view, document, go-to and app actions). |
| `src/components/AppToolbar.svelte` | 143 | 7,867 B | Top application toolbar, document identity, navigation, and primary actions. |
| `src/components/AssistantPanel.svelte` | 360 | 19,400 B | Deferred assistant surface and provider-status UI; no provider calls by default. |
| `src/components/BottomSheet.svelte` | 65 | 3,158 B | Modal bottom sheet built on Dialog for phone secondary actions. |
| `src/components/CommandPalette.svelte` | 44 | 2,760 B | Command-palette dialog and filtered command presentation. |
| `src/components/ContextMenu.svelte` | 140 | 7,894 B | Themed rendered/source context menu surface. |
| `src/components/Dialog.svelte` | 119 | 3,756 B | Reusable native dialog element with stack-aware Escape, focus restore, and modal inertness. |
| `src/components/DialogHeader.svelte` | 25 | 1,075 B | Title row for confirmation and information dialogs: one sentence-case heading, optional status icon, optional icon close button. |
| `src/components/DocumentLoading.svelte` | 25 | 1,139 B | Accessible two-phase document-open and preview-mount loading surface. |
| `src/components/DocumentSurface.svelte` | 358 | 20,982 B | Composes rendered document and lazy source-editor panes with shared selection callbacks. |
| `src/components/DocumentSwitcherSheet.svelte` | 58 | 2,585 B | Phone sheet that lists, switches and closes open documents. |
| `src/components/DocumentTabs.svelte` | 102 | 5,163 B | Document tab strip, active state, close affordances, and tab navigation events. |
| `src/components/DropOverlay.svelte` | 14 | 726 B | Calm full-window overlay ("Drop to open") shown during a file drag; pointer-transparent and counts-only. |
| `src/components/EditorRibbon.svelte` | 985 | 56,266 B | Editing ribbon actions for formatting, insertion, block movement, and review controls. |
| `src/components/EmptyState.svelte` | 27 | 1,101 B | Shared quiet empty/error state: icon, one-line title, optional detail and action; no card or illustration. |
| `src/components/ExternalLinkConfirm.svelte` | 23 | 1,164 B | Confirmation dialog before opening an unencrypted (http:) document link in the default browser. |
| `src/components/FileTree.svelte` | 225 | 9,087 B | Accessible bounded workspace file-tree rendering. |
| `src/components/Icon.svelte` | 101 | 5,474 B | Shared 24px outline icon set rendered as inline SVG. |
| `src/components/InspectorSidebar.svelte` | 114 | 8,868 B | Outline, links, issues, and properties inspector panels. |
| `src/components/LibrarySortMenu.svelte` | 85 | 4,106 B | Sort menu for the workspace tree: name or modified, direction, and folders first. |
| `src/components/MarkdownEditor.svelte` | 538 | 25,000 B | Lazy CodeMirror adapter with source changes, selections, Find, and coordinate conversion. |
| `src/components/MarkdownView.svelte` | 1,459 | 63,150 B | Rendered Markdown DOM, mapped selection, visual editing, drag/drop, and rich-content enhancement lifecycle. |
| `src/components/MediaPreview.svelte` | 171 | 8,333 B | Accessible image, video, embed, and diagram lightbox with outside-click, Escape, close, and bounded zoom controls. |
| `src/components/OutlineList.svelte` | 66 | 3,087 B | Outline rows with scroll-spy current-location marking, mountable in the inspector or a phone sheet. |
| `src/components/OutlineSheet.svelte` | 41 | 1,468 B | Phone Outline bottom sheet: the shared outline rows, current heading centred, closes before it navigates. |
| `src/components/QuickOpen.svelte` | 138 | 6,275 B | Keyboard-first file switcher over pinned, recent and workspace files with highlighted fuzzy matches. |
| `src/components/ReaderFullscreenBar.svelte` | 101 | 4,999 B | Renderer-focused fullscreen controls with independent sidebar toggles and reversible exit. |
| `src/components/ReaderRuntime.svelte` | 179 | 6,638 B | Renderless bridge that runs one reader session per document: position memory, folds, progress, find painting, and reader keys. |
| `src/components/ReaderShortcuts.svelte` | 31 | 1,584 B | Dialog listing the single-key reader shortcuts and how to turn them off. |
| `src/components/ReadingQuickControls.svelte` | 22 | 1,395 B | Drop-in text-size stepper for the Read-mode overflow menu and phone reader sheet. |
| `src/components/ReadingSettings.svelte` | 98 | 4,558 B | Settings Reading section: typeface, size, spacing, column width, justify and a live preview. |
| `src/components/RecentDocuments.svelte` | 168 | 8,936 B | Recent-document list with per-item removal, clear-history, and open actions. |
| `src/components/SegmentedControl.svelte` | 44 | 1,372 B | Generic accessible segmented radio control used by the reading settings. |
| `src/components/SettingsModal.svelte` | 60 | 7,616 B | Settings dialog for profile, compatibility, editing, assets, and application preferences. |
| `src/components/ThemePicker.svelte` | 71 | 2,887 B | Accessible theme radiogroup with live swatch previews, grouped Light, Dark and High contrast. |
| `src/components/Toast.svelte` | 44 | 1,763 B | Desktop toast for newsworthy status messages (via src/lib/status-message); the status bar stays the live region. |
| `src/components/UpdateBanner.svelte` | 23 | 912 B | Signed-update status and install confirmation banner. |
| `src/components/WelcomeScreen.svelte` | 58 | 2,442 B | Desktop welcome: mark, one primary action, recent documents, and keyboard hints as quiet text. |
| `src/components/WindowedList.svelte` | 170 | 7,334 B | Windowed list that builds only the rows near the viewport of a long list, with listitem positions, spacers and arrow-key navigation across the whole list. |
| `src/components/WorkspaceSidebar.svelte` | 228 | 14,866 B | Workspace open/scan controls, removable/clearable recent documents, search, and file navigation sidebar. |
| `src/main.ts` | 17 | 643 B | Svelte/Tauri application bootstrap and root mount. |
| `src/styles.css` | 35 | 1,397 B | Global style entry point importing the split stylesheet modules. |
| `src/styles/app-shell.css` | 567 | 53,774 B | Application shell layout, panes, toolbar, tabs, dialogs, menus, and shared visual tokens. |
| `src/styles/assistant-panel.css` | 44 | 4,435 B | Assistant panel styling. |
| `src/styles/chrome.css` | 241 | 19,502 B | Desktop chrome scales (type, spacing, motion, radius, elevation) plus toolbar crumbs, tabs, status bar, toast, find bar, edge handles, welcome, empty state, loading, palette, and context menu styling. |
| `src/styles/dialog.css` | 113 | 7,005 B | Native dialog host styling, backdrop, and top-layer resets. |
| `src/styles/editor-ribbon.css` | 152 | 12,454 B | Editor ribbon and formatting control styling. |
| `src/styles/file-tree.css` | 20 | 1,790 B | Workspace file-tree styling. |
| `src/styles/fonts.css` | 48 | 2,376 B | Bundled Literata and Atkinson Hyperlegible @font-face rules (local woff2, font-display swap, no network). |
| `src/styles/inspector.css` | 10 | 446 B | Inspector sidebar styling. |
| `src/styles/library.css` | 197 | 8,829 B | Library styles: Quick Open rows, tree pin stars, sort menu, Pinned and Recent groups, with phone sizing. |
| `src/styles/markdown-editor.css` | 38 | 3,630 B | CodeMirror/source-editor styling. |
| `src/styles/markdown-view.css` | 266 | 28,111 B | Rendered Markdown, mapped decorations, visual editing, and rich-content styling. |
| `src/styles/media-preview.css` | 33 | 4,332 B | Zoomable image, video, embed, and diagram preview dialog styling with responsive and reduced-motion behavior. |
| `src/styles/mobile-dialogs.css` | 158 | 9,122 B | Phone dialog rules: safe-area bounds and the full-screen Settings page with 48px controls. |
| `src/styles/mobile-document.css` | 784 | 34,603 B | Phone reading page, welcome, find bar and block-handle styles. |
| `src/styles/mobile-edit.css` | 619 | 28,096 B | Phone formatting bar, sheets, source editor, reader bar and media viewer styles. |
| `src/styles/mobile-files.css` | 133 | 3,805 B | Phone styling for the Recent bottom sheet. |
| `src/styles/mobile-landscape.css` | 66 | 3,628 B | Phone-landscape shell styles: slim chrome, edge rails, single-row ribbon and compact welcome. |
| `src/styles/mobile-portrait.css` | 18 | 746 B | Phone-portrait shell styles: compact toolbar, scrolling tabs, stacked welcome and touch-sized controls. |
| `src/styles/mobile-shell.css` | 614 | 32,629 B | Phone app bar, bottom bar, drawers and sheet-list styles. |
| `src/styles/mobile.css` | 207 | 9,549 B | Shared non-desktop shell styles: safe areas, overlay drawers, scrim and touch affordances. |
| `src/styles/reader-features.css` | 156 | 6,637 B | Reader feature styles: progress hairline, continue chip, heading folds, find highlights, and shortcut list. |
| `src/styles/reader-fullscreen.css` | 27 | 2,972 B | Reader-focused fullscreen shell, sidebar controls, and responsive focus-bar styling. |
| `src/styles/recent-documents.css` | 17 | 1,950 B | Recent-document list styling. |
| `src/styles/settings-appearance.css` | 103 | 8,377 B | Settings theme picker, segmented controls, typeface options, text-size slider and live reading preview. |
| `src/styles/themes.css` | 207 | 16,477 B | Theme catalogue: one colour-token block per html[data-theme] id (plus live swatch previews) and Graphviz recolouring. |
| `src/styles/tokens.css` | 60 | 2,959 B | Non-colour design tokens, derived tints and aliases, reading-preference defaults, and ::selection. |
| `src/styles/update-banner.css` | 13 | 1,282 B | Update banner styling. |
| `src/test-support.ts` | 8 | 386 B | Test helper that narrows optional fixtures without non-null assertions. |
| `src/vite-env.d.ts` | 11 | 265 B | Vite environment and asset type declarations. |

### Frontend libraries and contracts

These modules are the preferred home for pure transitions, source-coordinate rules, bounded queues, and testable browser adapters.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src/lib/acceptance-app-support.ts` | 109 | 4,806 B | Shared app-facing callbacks and helpers used by packaged acceptance probes. |
| `src/lib/acceptance-app.ts` | 310 | 14,221 B | Acceptance-probe orchestration through the real application shell. |
| `src/lib/acceptance-bridge.ts` | 356 | 15,063 B | Browser/native acceptance bridge and deterministic probe state. |
| `src/lib/acceptance-input.ts` | 83 | 4,132 B | Synthetic keyboard, pointer, composition, and DOM input helpers. |
| `src/lib/acceptance-runner-types.ts` | 11 | 305 B | Types shared by acceptance runners and probe steps. |
| `src/lib/acceptance-runner.ts` | 164 | 7,343 B | Reusable acceptance step runner and reporting. |
| `src/lib/acceptance-selection.ts` | 272 | 10,401 B | Selection-specific acceptance probes and exact source/render assertions. |
| `src/lib/android-chrome.ts` | 108 | 5,256 B | Android-only reporter that sends the shell background colour to native system chrome whenever the theme, meta theme-color or colour scheme changes. |
| `src/lib/app-dialogs.svelte.ts` | 135 | 4,049 B | Reactive dialog state: which application dialogs are open and the data each needs. |
| `src/lib/app-dom.ts` | 119 | 5,087 B | Single home for shell reads of child DOM state (dirty blocks, map-id lookups, pane roots). |
| `src/lib/app-platform.ts` | 37 | 1,237 B | Platform helpers returning outcomes: external URLs, clipboard, and motion preference. |
| `src/lib/app-settings.svelte.ts` | 193 | 7,859 B | Reactive settings store with change-driven persistence through typed native commands. |
| `src/lib/app-settings.ts` | 194 | 7,505 B | Typed persisted application settings with native and browser fallback boundaries. |
| `src/lib/app-shell.ts` | 79 | 2,897 B | Shared shell contracts, tab construction, and source-map selection helpers. |
| `src/lib/app-startup.ts` | 115 | 5,007 B | Startup sequencing: parallel native event registration, settings load, and startup path opening. |
| `src/lib/app-updater.svelte.ts` | 230 | 8,031 B | Reactive updater controller wrapping update checks, dismissal, and install progress. |
| `src/lib/app-utils.ts` | 38 | 1,610 B | Cross-platform Markdown association/path helpers and safe export escaping. |
| `src/lib/asset-drop.ts` | 29 | 1,101 B | Pure planning for dropped-asset insertion and grant handling. |
| `src/lib/asset-path.ts` | 25 | 1,068 B | Asset-folder normalization and safe relative asset path helpers. |
| `src/lib/assistant-settings.ts` | 80 | 2,930 B | Assistant preference types and persisted setting helpers. |
| `src/lib/back-guard.ts` | 102 | 3,359 B | Holds a history entry while a phone drawer or sheet is open so system Back closes the topmost overlay. |
| `src/lib/backlinks.svelte.ts` | 70 | 2,733 B | Keyed backlinks loader with stale-result protection for the inspector. |
| `src/lib/block-move.ts` | 298 | 10,913 B | Source-preserving mapped block movement and valid target calculation. |
| `src/lib/block-selection.ts` | 67 | 2,116 B | Rendered block selection and source-span selection helpers. |
| `src/lib/browser-settings.ts` | 21 | 683 B | Safe local browser-preview setting persistence. |
| `src/lib/clipboard.ts` | 8 | 335 B | Lazy clipboard conversion boundary for HTML, text, and image data. |
| `src/lib/command-registry.ts` | 161 | 6,253 B | Single command registry feeding the palette, native menu events, and keyboard shortcuts. |
| `src/lib/compatibility.ts` | 47 | 1,628 B | Compatibility-target issue filtering and calm status summaries. |
| `src/lib/context-copy.ts` | 33 | 1,328 B | Context-menu copy resolution for rendered, source, and complete-document content. |
| `src/lib/cooperative.ts` | 105 | 3,827 B | Generator-based cooperative execution: sync and time-sliced drivers, plus a yielding stable merge sort. |
| `src/lib/csp-nonce.ts` | 15 | 768 B | Reads the host-injected style nonce so runtime <style> elements (CodeMirror) are not blocked by CSP. |
| `src/lib/deferred-metrics.svelte.ts` | 60 | 1,814 B | Debounced document metrics so large edits do not recount on every keystroke. |
| `src/lib/details-edit.ts` | 65 | 2,431 B | Safe source patching for HTML details-summary visual edits. |
| `src/lib/dialog-stack.svelte.ts` | 97 | 3,121 B | Dialog stack that decides which layer Escape and focus restoration apply to. |
| `src/lib/document-diagnostics.ts` | 253 | 9,933 B | Idle-safe local Markdown diagnostics plus filesystem/reference issue merge helpers. |
| `src/lib/document-loading-controller.svelte.ts` | 142 | 4,668 B | Loading-state controller for document open and render with mount-wait timeout. |
| `src/lib/document-loading.ts` | 44 | 1,123 B | Generation-guarded loading phases and human-readable document-size formatting. |
| `src/lib/document-metrics.ts` | 40 | 1,283 B | Bounded document size, line, and character metrics. |
| `src/lib/document-opener.ts` | 115 | 4,805 B | One document-open pipeline with a single history policy for files, links, tree items, and search hits. |
| `src/lib/document-recovery-controller.ts` | 67 | 2,114 B | Serialized, bounded-latency recovery snapshots and shutdown draining. |
| `src/lib/document-revision.ts` | 146 | 5,378 B | Source/render revision tuple, mapping-source selection, and stale-map guards. |
| `src/lib/document-store.svelte.ts` | 121 | 3,933 B | Reactive tab and document store holding raw tab state, active tab, and navigation history. |
| `src/lib/document-surface.ts` | 120 | 5,099 B | Typed model and actions contracts between the shell and DocumentSurface. |
| `src/lib/document-tab-revision.ts` | 121 | 3,725 B | Pure tab transitions for source edits, render completion, snapshots, and visual history. |
| `src/lib/drop-state.ts` | 61 | 2,376 B | Drag-to-open view state: parses the native count-only `drag-state` payload and decides the drop prompt text and tone. |
| `src/lib/fence.ts` | 82 | 3,316 B | Fenced-code context and body extraction helpers. |
| `src/lib/find-state.svelte.ts` | 56 | 1,602 B | Find-in-document state derived from the authoritative source. |
| `src/lib/find.ts` | 154 | 6,507 B | Document Find matching and source-map projection to rendered IDs. |
| `src/lib/footnotes.ts` | 76 | 3,408 B | Restores footnote anchor ids and accessible names that sanitization drops from rendered footnotes. |
| `src/lib/formatting.ts` | 176 | 6,359 B | Source-range formatting actions and bounded text-edit results. |
| `src/lib/heading-collapse.ts` | 233 | 10,463 B | View-only heading section folding for the rendered article (never written to the file). |
| `src/lib/html-sub-spans.ts` | 271 | 10,711 B | Source-aware HTML sub-span extraction for mapped rendered content. |
| `src/lib/image-editor.ts` | 245 | 9,096 B | Source-preserving direct-image property parsing and safe layout serialization. |
| `src/lib/inert-media-html.ts` | 8 | 493 B | Deactivation of browser resource attributes before rendered HTML mounting. |
| `src/lib/inserts.ts` | 343 | 14,580 B | Source-preserving Markdown insertion, image, heading, and block helpers. |
| `src/lib/invoke-error.ts` | 72 | 2,248 B | Typed normalization of Tauri invoke errors and scan-depth input. |
| `src/lib/ipc.ts` | 406 | 14,777 B | Typed frontend/native command wrappers and opaque grant/document boundaries. |
| `src/lib/keyed-list.ts` | 17 | 700 B | Collision-free keyed-each key builder for lists with repeating identities. |
| `src/lib/large-document-mount.ts` | 628 | 25,397 B | Time-sliced progressive mounting of trusted rendered HTML: first screenful at once, content-visibility chunk wrappers, sliced source-map attach, mount-progress signal. |
| `src/lib/latest-task-queue.ts` | 36 | 1,132 B | Single-flight latest-request queue with stale-key invalidation. |
| `src/lib/layout-policy-status.ts` | 60 | 2,372 B | Marks the status bar message as fresh for a few seconds when real news arrives so phones can show it as a transient snackbar. |
| `src/lib/layout-policy.svelte.ts` | 84 | 3,385 B | Reactive layout state that publishes the regular/compact/short layout kind on the document element. |
| `src/lib/layout-policy.ts` | 86 | 3,586 B | Pure rules that classify the viewport as regular, compact (portrait phone) or short (landscape phone). |
| `src/lib/library.svelte.ts` | 113 | 3,960 B | Library state: pinned files, tree sort preferences and the reopen-last-folder switch, with native pin and reopen wrappers. |
| `src/lib/library.ts` | 326 | 12,679 B | Pure library logic: tree sorting, Quick Open item building, fuzzy matching and highlight runs, and recent/pinned grouping. |
| `src/lib/line-ending-coords.ts` | 135 | 4,785 B | CRLF/LF and UTF-16/UTF-8 coordinate conversion at the editor boundary. |
| `src/lib/link-editor.ts` | 131 | 4,474 B | Source-preserving direct, shared-reference, and constrained raw-HTML link property editing. |
| `src/lib/mapped-element-index.ts` | 92 | 3,857 B | Rendered-DOM element index and length/interval-sorted selection entries, built synchronously or in time slices. |
| `src/lib/markdown-profile.ts` | 33 | 1,345 B | Markdown profile and diagram capability policy. |
| `src/lib/markdown-tooltip.ts` | 35 | 1,724 B | Delayed accessible tooltip state and content helpers. |
| `src/lib/markdown-view-attachments.ts` | 420 | 19,012 B | Post-mount attachments for the rendered pane: anchors, lazy media, copy buttons, diagrams, delegated links. |
| `src/lib/markdown-view-block-controls.ts` | 547 | 23,308 B | Rendered block grip, delete, drag-preview, keyboard-move, and drop-target lifecycle. |
| `src/lib/markdown-view-block-editing.ts` | 270 | 11,504 B | Rendered block editing and source-patch adapters. |
| `src/lib/markdown-view-decoration.ts` | 189 | 7,269 B | Rendered selection, hover, and mapped DOM decoration helpers. |
| `src/lib/markdown-view-dom-commit.ts` | 258 | 12,116 B | Guarded full and incremental rendered DOM commit planning. |
| `src/lib/markdown-view-dom.ts` | 301 | 12,188 B | Rendered DOM lookup, mapping, selection, and coordinate helpers. |
| `src/lib/markdown-view-insertion.ts` | 210 | 8,692 B | Rendered insertion-zone and visual insertion behavior. |
| `src/lib/markdown-view-render.ts` | 160 | 6,306 B | Rendered view enhancement/render adapter orchestration. |
| `src/lib/markdown-view-rendered-selection.ts` | 626 | 31,359 B | Delegated rendered-pane pointer, focus, and selection bridge. |
| `src/lib/markdown-view-rich-content.ts` | 324 | 13,869 B | Lazy image, diagram, math, and rich-content enhancement. |
| `src/lib/markdown-view-visual-blocks.ts` | 754 | 31,980 B | Delegated visual block editing with lazily created per-block draft state. |
| `src/lib/markdown-view-visual-editing.ts` | 215 | 7,502 B | Visual-edit lifecycle, caret, composition, and source-patch callbacks. |
| `src/lib/media-asset-cache.ts` | 44 | 1,869 B | Bounded media reuse with coalesced requests and retryable failures. |
| `src/lib/media-preview.ts` | 46 | 1,132 B | Display-only media preview types and bounded zoom-step helpers. |
| `src/lib/media.ts` | 145 | 5,802 B | Validated local/direct/provider media insertion, embed normalization, and source-safe reference policy. |
| `src/lib/mermaid-runtime.ts` | 8 | 263 B | Lazy Mermaid runtime facade used by the optional renderer build. |
| `src/lib/paste.ts` | 227 | 9,260 B | Semantic clipboard/import conversion and safe Markdown normalization. |
| `src/lib/performance.ts` | 116 | 3,394 B | Opt-in low-overhead counters and timing spans without source/path recording. |
| `src/lib/project-links.ts` | 9 | 352 B | Explicit HTTPS project, author, and Venmo links used by About/support actions. |
| `src/lib/radio-group.ts` | 17 | 855 B | Keyboard model (arrows, Home, End, wrap, RTL) shared by the Settings radio groups. |
| `src/lib/raw-view-position.ts` | 100 | 4,104 B | Carries the reading place across a phone Rendered/Raw switch as an authored source offset. |
| `src/lib/reader-keys.ts` | 132 | 5,896 B | Single-key reader shortcut table, text-entry guards, chord handling, and scroll targets. |
| `src/lib/reader-session.ts` | 715 | 28,156 B | Per-document reader controller: restores and saves reading position, folds, scroll-spy, progress, and in-document links. |
| `src/lib/reader-state.svelte.ts` | 89 | 3,275 B | Shared reactive reader state (progress, active heading, fold counts) and the shell-facing reader API. |
| `src/lib/reader-test-layout.ts` | 82 | 3,520 B | Test-only fake layout so jsdom can exercise scroll, position, and fold geometry. |
| `src/lib/reading-metrics.ts` | 148 | 5,473 B | CJK-aware reading-time estimate and progress formatting from Markdown source. |
| `src/lib/reading-options.ts` | 110 | 5,547 B | Reading-preference vocabulary, defaults, normalisation of untrusted values, and CSS-variable mapping. |
| `src/lib/reading-position.ts` | 258 | 10,793 B | Reading anchors (heading, block, offset) captured from and resolved against the rendered article. |
| `src/lib/reading-prefs.svelte.ts` | 181 | 6,090 B | Reading-preference store: applies --reader-* variables, persists natively, and mirrors for pre-paint. |
| `src/lib/reading-store.ts` | 174 | 6,294 B | Webview wrapper for the native reading-state store with a bounded browser fallback. |
| `src/lib/recent-documents.ts` | 94 | 3,976 B | Bounded recent-path normalization, recency ordering, and safe history removal. |
| `src/lib/reference-editor.ts` | 252 | 9,771 B | Shared Markdown reference-definition discovery and bounded occurrence/definition transactions. |
| `src/lib/relative-time.ts` | 18 | 952 B | Short last-opened wording for the library ("12 min ago", "yesterday"). |
| `src/lib/render-controller.ts` | 190 | 7,449 B | Render generations, latest-only coalescing, debounce, stale guards, snapshots, and recovery callbacks. |
| `src/lib/render-guard.ts` | 9 | 329 B | Pure source/generation equality guard for accepted render results. |
| `src/lib/rendered-find.ts` | 135 | 5,711 B | CSS Custom Highlight painting of Find matches inside the rendered article. |
| `src/lib/rendered-frame.ts` | 569 | 23,277 B | Decoder and fixture encoder for the binary MDRF rendered-output IPC frame (header JSON, raw HTML, columnar source map). |
| `src/lib/rendered-pane-contract.ts` | 41 | 1,251 B | Rendered-pane editing and interaction contract helpers. |
| `src/lib/rendered-snapshot-cache.ts` | 121 | 4,556 B | Bounded reuse/restoration of already-produced rendered snapshots. |
| `src/lib/rich-visual-edit.ts` | 180 | 7,452 B | Rich rendered element visual-edit planning and source replacement. |
| `src/lib/safe-image.ts` | 48 | 1,813 B | Safe image source and rendered-image policy helpers. |
| `src/lib/selection-bridge.ts` | 58 | 2,107 B | Exact bidirectional rendered/source selection projection against current maps. |
| `src/lib/selection-highlight.ts` | 39 | 1,751 B | Non-mutating rendered text-range highlighting with safe fallback. |
| `src/lib/shell-selection.svelte.ts` | 46 | 1,764 B | Cross-pane selection state owned by the shell: source caret, hovered block, selected block. |
| `src/lib/slash.ts` | 236 | 11,802 B | Slash-command availability, parsing, and source insertion helpers. |
| `src/lib/source-completions.ts` | 326 | 11,564 B | Context-aware source completion contexts for commands, anchors, references, paths, fences, HTML, and words. |
| `src/lib/source-context.ts` | 121 | 4,991 B | Source-editor context target and map lookup helpers. |
| `src/lib/source-history.ts` | 61 | 2,238 B | Bounded source undo/redo history entries and append logic. |
| `src/lib/source-map.ts` | 1,153 | 48,343 B | Source-map range ownership, byte/character conversion, and mapped selection resolution. |
| `src/lib/source-patch.ts` | 113 | 4,218 B | Validated source-range patch application without whole-document reserialization. |
| `src/lib/source-selection-index.ts` | 291 | 11,103 B | Indexed source-map overlap queries for repeated selection projection. |
| `src/lib/source-sync.ts` | 90 | 3,277 B | CodeMirror change-range synchronization into authoritative source text. |
| `src/lib/source-viewport.ts` | 37 | 1,616 B | Registry of the mounted Raw editor scroll position (top source offset, reveal) for the shell. |
| `src/lib/span-table.ts` | 382 | 14,372 B | Typed-array span table with lazy MappedSpan materialisation and id/range/kind queries shared by packed and array-backed source maps. |
| `src/lib/spellcheck.ts` | 25 | 854 B | Local WebView spell-check attributes and bounded visual-editor exclusions. |
| `src/lib/split-link.svelte.ts` | 35 | 913 B | Persisted Link scrolling preference store (setting splitLinkScroll, default on). |
| `src/lib/split-scroll-link.ts` | 308 | 13,975 B | Split view linked scrolling: source-map anchored two-pane alignment with input ownership, echo guard, and end blending. |
| `src/lib/status-line.svelte.ts` | 48 | 1,243 B | Status-line message constants and sticky-message policy. |
| `src/lib/status-message.ts` | 44 | 2,322 B | Shared status-message semantics: tone classification and which messages deserve a visible toast (desktop toast; phone snackbar shares the chatter filter). |
| `src/lib/tab-history.ts` | 72 | 2,263 B | Pure back/forward tab-history removal and replacement. |
| `src/lib/table-edit.ts` | 339 | 13,769 B | Safe GFM table selection context and source-preserving table edits. |
| `src/lib/task-scheduler.ts` | 111 | 4,133 B | Task-yield primitive (scheduler.yield / postTask / MessageChannel) and time-budget slices for main-thread work. |
| `src/lib/themes.ts` | 136 | 6,227 B | Theme catalogue (ids, labels, groups, legacy ids), applying a theme, and the theme-color meta. |
| `src/lib/toc.ts` | 143 | 4,983 B | Table-of-contents heading tree construction. |
| `src/lib/types.ts` | 252 | 5,431 B | Shared frontend IPC, document, rendering, workspace, and diagnostics types. |
| `src/lib/updater.ts` | 226 | 7,661 B | Signed updater checks, retry-safe install lifecycle, readable notes, banner policy, and diagnostics. |
| `src/lib/view-labels.ts` | 22 | 844 B | User-facing names of the Rendered / Raw / Split view modes (one place to rename Raw back to Source). |
| `src/lib/view-mode.ts` | 79 | 2,516 B | Startup preference normalization, initial pane state, and active-mode visibility helpers. |
| `src/lib/view-state.svelte.ts` | 77 | 3,430 B | Reactive view-mode state with persisted startup preference. |
| `src/lib/visual-draft.ts` | 25 | 980 B | Visual draft state and bounded draft source patch helpers. |
| `src/lib/visual-edit.ts` | 75 | 3,718 B | Simple rendered block edit classification and Markdown serialization. |
| `src/lib/visual-editor-contract.ts` | 75 | 2,086 B | Shared rendered-block capability vocabulary for editing, properties, movement, deletion, and source escape hatches. |
| `src/lib/visual-structure.ts` | 365 | 15,338 B | Mapped heading/list/table structure editing patches. |
| `src/lib/visual-text-transaction.ts` | 132 | 5,013 B | Source-preserving visible-text transactions for rendered Markdown editing. |
| `src/lib/window-title.ts` | 15 | 740 B | Native window title text: "Document title — Markdown Desktop" with a leading bullet while unsaved. |

### Native Rust core

Rust owns filesystem, security, decoding, rendering, persistence, workspace indexing, and native integration. `store.rs` reexports the split store domains.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `src-tauri/src/acceptance.rs` | 173 | 6,547 B | Native acceptance fixture setup and probe command boundary. |
| `src-tauri/src/asset_ops.rs` | 498 | 17,707 B | Native local/remote asset validation and filesystem operations. |
| `src-tauri/src/assistant.rs` | 1,000 | 33,371 B | Deferred assistant/provider boundary and local provider lifecycle types. |
| `src-tauri/src/default_app.rs` | 447 | 14,755 B | Platform default-Markdown-application detection and registration helpers. |
| `src-tauri/src/display_path.rs` | 68 | 2,131 B | Human-facing path text: strips Windows verbatim prefixes for UI and shell integrations. |
| `src-tauri/src/document_lint.rs` | 41 | 1,657 B | Filesystem/reference linting independent from the expensive render path. |
| `src-tauri/src/drag_open.rs` | 415 | 14,731 B | Drag-to-open: classifies dropped paths, sends the webview a path-free `drag-state`, and on drop issues one-use document/workspace grants (`drop-open`) while image drops keep the `asset-drop` flow. |
| `src-tauri/src/github_host_oracle.rs` | 123 | 4,201 B | GitHub README compatibility fixture/oracle implementation. |
| `src-tauri/src/lib.rs` | 339 | 13,963 B | Tauri builder, plugin order, menus, command registration, and app lifecycle. |
| `src-tauri/src/main.rs` | 6 | 190 B | Native process entry point delegating to the Tauri library. |
| `src-tauri/src/markdown.rs` | 2,140 | 83,046 B | Comrak rendering, sanitization, diagnostics, metadata, and render orchestration. |
| `src-tauri/src/markdown_incremental.rs` | 844 | 30,169 B | Incremental Markdown block-cache invalidation and partial render planning. |
| `src-tauri/src/markdown_source_map.rs` | 908 | 32,718 B | Source-map construction, byte ranges, mapped HTML metadata, and coordinate helpers. |
| `src-tauri/src/media_stream.rs` | 221 | 7,691 B | Document-owned opaque media grants and bounded native byte-range serving. |
| `src-tauri/src/mobile_chrome.rs` | 150 | 5,169 B | Android system chrome bridge: validates the page background colour and forwards it to the SystemChrome plugin (bar icon contrast, window colour, splash theme). |
| `src-tauri/src/mobile_files.rs` | 1,594 | 62,423 B | Android/iOS storage adapter: bounded import of picked URIs to private working copies, name sanitizing, Save As export and stale-import cleanup. |
| `src-tauri/src/mobile_intents.rs` | 354 | 13,924 B | Android Open-with and Share intake: validates intent batches, imports through mobile_files and queues documents for the webview. |
| `src-tauri/src/model.rs` | 240 | 6,376 B | Shared native data models serialized across IPC. |
| `src-tauri/src/performance.rs` | 35 | 1,146 B | Opt-in native performance measurement commands. |
| `src-tauri/src/phase0_benchmark.rs` | 145 | 5,768 B | Native Phase 0 render/index benchmark harness. |
| `src-tauri/src/reading_state.rs` | 512 | 17,285 B | Rust-owned bounded LRU of per-document reading position, folded sections, and last-opened time, with validated atomic persistence. |
| `src-tauri/src/reference_validation.rs` | 119 | 4,415 B | Comrak proof of a shared reference definition before source-range editing. |
| `src-tauri/src/remote_tls.rs` | 61 | 2,341 B | TLS root policy for outbound HTTPS clients: bundled webpki roots on Android (the platform verifier needs a JVM handle), platform defaults elsewhere. |
| `src-tauri/src/render_frame.rs` | 1,126 | 43,165 B | Binary MDRF IPC frame encoder: raw HTML, packed sourcepos attributes, and the columnar varint source map returned by render commands. |
| `src-tauri/src/security.rs` | 346 | 12,542 B | Canonical path, grant, URL, asset, SVG, and capability security boundary. |
| `src-tauri/src/settings.rs` | 1,237 | 46,665 B | Rust-owned settings and recent-documents commands with fixed keys, schemas, size caps, and legacy-store migration. |
| `src-tauri/src/source_format.rs` | 306 | 10,060 B | Encoding, BOM, line-ending, final-newline, and atomic source-format preservation. |
| `src-tauri/src/store.rs` | 818 | 29,780 B | Save, conflict, watcher, atomic-write, lifecycle orchestration, and domain reexports. |
| `src-tauri/src/store_assets.rs` | 1,128 | 39,724 B | Asset resolution, staging, safe copy/link, and consolidation commands. |
| `src-tauri/src/store_documents.rs` | 804 | 26,879 B | Document open/read/render and document record/recovery helpers. |
| `src-tauri/src/store_paths.rs` | 743 | 25,376 B | Native pickers, one-use path grants, and bounded import reads. |
| `src-tauri/src/store_recovery.rs` | 474 | 17,186 B | Recovery snapshot save, list, restore, and discard lifecycle. |
| `src-tauri/src/store_types.rs` | 442 | 14,902 B | Native shared state, identifiers, errors, grants, and initialization. |
| `src-tauri/src/store_workspace.rs` | 925 | 34,773 B | Workspace open/refresh, indexing, search, scan depth, and tree commands. |
| `src-tauri/src/watch.rs` | 94 | 3,521 B | Trailing-edge debouncer that coalesces filesystem watcher event bursts into one action. |
| `src-tauri/src/workspace_scan.rs` | 1,033 | 38,460 B | Bounded workspace traversal and Markdown descendant tree construction. |

### Maintenance, build, and acceptance scripts

Use these scripts through the package commands documented in `README.md`; they are project-scoped and should preserve dry-run/apply boundaries.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `scripts/accessibility_audit.mjs` | 236 | 10,072 B | Static accessibility and capability audit used by verification. |
| `scripts/align-typescript.mjs` | 15 | 1,182 B | Keeps supported TypeScript package lines aligned with the Svelte toolchain. |
| `scripts/android-icons.mjs` | 224 | 9,691 B | Renders the Android launcher, adaptive and splash artwork from the canonical icon.png into src-tauri/mobile-android/res (--check verifies it is current). |
| `scripts/android-versions.mjs` | 358 | 17,269 B | Pins the Android Gradle, AGP, Kotlin and AndroidX versions and idempotently patches the generated Android project. |
| `scripts/app_lifecycle_browser.mjs` | 74 | 5,865 B | Runs the real browser lifecycle fixture for recovery, shutdown, preview, and save failure flows. |
| `scripts/architecture_inventory.mjs` | 600 | 54,850 B | Generates and checks this architecture file inventory from the current tree. |
| `scripts/block_drag_browser.mjs` | 92 | 4,691 B | Runs an isolated headless Chromium mouse drag against the rendered block handle. |
| `scripts/build_app.mjs` | 117 | 5,189 B | Stages platform-specific portable and installable application artifacts. |
| `scripts/build_optional_renderers.mjs` | 49 | 1,755 B | Builds Mermaid and other optional renderer assets outside the startup graph. |
| `scripts/check-theme-contrast.mjs` | 259 | 11,357 B | WCAG 2.2 AA contrast gate over every theme in themes.css (AAA text for high-contrast themes). |
| `scripts/check-theme-parity.mjs` | 200 | 11,444 B | Cross-checks theme ids, labels, tokens, pre-paint script, Rust validation, docs and bundled fonts. |
| `scripts/fixtures/acceptance-video.webm.base64` | 1 | 833 B | Small checked-in media fixture used to exercise packaged local-video streaming. |
| `scripts/fixtures/app-review.html` | 3 | 276 B | Vite-served application review fixture shell for lifecycle and accessibility evidence. |
| `scripts/fixtures/app-review.ts` | 75 | 5,872 B | Simulated native bridge and real App shell fixture used by browser review gates. |
| `scripts/fixtures/block-drag-fixture.ts` | 37 | 1,297 B | Mounts a small mapped MarkdownView fixture and records the source-safe move result. |
| `scripts/fixtures/block-drag.html` | 17 | 520 B | Vite-served browser fixture page for real mouse-driven block-move verification. |
| `scripts/fixtures/large-doc.html` | 3 | 283 B | Browser fixture page: the real application opening a pre-rendered MDRF frame for mount profiling. |
| `scripts/fixtures/large-doc.ts` | 48 | 2,782 B | Simulated Tauri IPC serving a pre-rendered MDRF frame to the real application shell for mount profiling. |
| `scripts/fixtures/media-privacy-fixture.ts` | 28 | 1,167 B | Mounts MarkdownView with toggleable remote media for the privacy browser gate. |
| `scripts/fixtures/media-privacy.html` | 11 | 319 B | Vite-served page for the remote-media privacy browser gate. |
| `scripts/fixtures/mermaid-visual.html` | 86 | 2,004 B | Vite-served visual fixture page for inspecting the Mermaid Markdown rendering path. |
| `scripts/fixtures/mermaid-visual.ts` | 41 | 1,816 B | Loads the Mermaid Markdown fixture through the production rich-content renderer and asserts visible native SVG labels. |
| `scripts/fixtures/mobile-document-fixture.html` | 3 | 357 B | Browser entry page for the phone document-surface gate. |
| `scripts/fixtures/mobile-document-fixture.ts` | 218 | 14,457 B | Simulated-IPC fixture for the phone document-surface gate (reading, welcome, find, edit handles). |
| `scripts/fixtures/mobile-edit-fixture.html` | 3 | 350 B | Browser entry page for the phone editing gate. |
| `scripts/fixtures/mobile-edit-fixture.ts` | 192 | 12,203 B | Simulated-IPC fixture for the phone editing gate (formatting bar, sheets, reader focus, media preview). |
| `scripts/fixtures/mobile-landscape-fixture.html` | 3 | 355 B | Browser entry page for the phone-landscape layout gate. |
| `scripts/fixtures/mobile-landscape-fixture.ts` | 103 | 8,516 B | Simulated-IPC fixture (document, image, recents, welcome mode) for the phone-landscape layout gate. |
| `scripts/fixtures/mobile-portrait-fixture.html` | 3 | 355 B | Browser entry page for the phone-portrait layout gate. |
| `scripts/fixtures/mobile-portrait-fixture.ts` | 178 | 11,855 B | Simulated-IPC fixture for the phone-portrait layout gate. |
| `scripts/fixtures/reader-fixture.html` | 3 | 338 B | Browser entry page for the reader gate. |
| `scripts/fixtures/reader-fixture.ts` | 278 | 18,070 B | Simulated-IPC fixture for the reader gate (long document, reading-state store, footnotes, links). |
| `scripts/fixtures/split-fixture.html` | 3 | 283 B | Browser entry page for the Split view gate. |
| `scripts/fixtures/split-fixture.ts` | 66 | 4,089 B | Real-frame (Rust-rendered MDRF) fixture with simulated IPC and settings for the Split view gate. |
| `scripts/fixtures/split-probe.ts` | 42 | 2,253 B | In-page pane-position probe (source lines through the app source-map code) shared by the Split and landscape gates. |
| `scripts/full_upgrade.mjs` | 94 | 5,738 B | Runs the explicit reversible stable dependency/toolchain/CI upgrade workflow. |
| `scripts/generate_github_fixtures.mjs` | 12 | 416 B | Generates pinned GitHub README compatibility fixtures. |
| `scripts/github_host_oracle.mjs` | 35 | 1,257 B | Runs the GitHub-host fixture/oracle verification command. |
| `scripts/globals.d.ts` | 14 | 545 B | Ambient window globals read by browser acceptance scripts for script type-checking. |
| `scripts/lib/browser.mjs` | 47 | 1,759 B | Shared Vite dev server plus headless Chromium harness for the browser gates, bound to a free port. |
| `scripts/lib/mobile-shell-gate.mjs` | 428 | 41,003 B | Shared Playwright helpers for the phone shell gates (viewports, sheets, drawers, overflow metrics). |
| `scripts/lib/process.mjs` | 54 | 2,454 B | Shared shell-free process spawning with validated Windows pnpm/npm shim handling. |
| `scripts/lib/split-sample.mjs` | 49 | 2,060 B | Deterministic Markdown sample (marks, links, footnotes, lists, table, code) for the Split view gate. |
| `scripts/lib/target.mjs` | 49 | 1,967 B | Shared Rust target-triple parsing for build staging and native smoke checks. |
| `scripts/lib/updater-manifest.mjs` | 254 | 12,489 B | Pure updater release verification: asset/manifest structure and minisign Ed25519 signature checks. |
| `scripts/lint-scripts.mjs` | 39 | 1,445 B | Syntax-checks every project script with node --check without adding a dependency. |
| `scripts/measure_mount_tasks.mjs` | 306 | 19,561 B | Manual Chromium measurement of large-document open under CPU throttling: time to first block, completion, longest tasks, CPU-profile and trace attribution (not a gate). |
| `scripts/measure_render_frame.mjs` | 135 | 6,566 B | Manual Chromium measurement of rendered-frame decode, mount, and heap cost against the JSON-era payload (not a gate). |
| `scripts/media_privacy_browser.mjs` | 25 | 1,836 B | Real-browser initial-load and lazy-loading remote-media privacy regression gate. |
| `scripts/mobile_document_browser.mjs` | 826 | 56,111 B | Playwright gate for the phone document surface: reading metrics, welcome, find bar, block handles and desktop invariance. |
| `scripts/mobile_edit_browser.mjs` | 609 | 37,261 B | Playwright gate for the phone editing experience: docked formatting bar, command coverage, sheets, reader focus and media preview. |
| `scripts/mobile_landscape_browser.mjs` | 479 | 32,756 B | Playwright gate for the phone-landscape shell: chrome sizes, Split, drawers, insets, rotation round trip and desktop invariance. |
| `scripts/mobile_portrait_browser.mjs` | 470 | 28,248 B | Playwright gate for the phone-portrait shell: overflow, touch targets, single surface, drawers and desktop invariance. |
| `scripts/native_smoke.mjs` | 86 | 5,349 B | Runs native command and packaged-runtime smoke checks. |
| `scripts/normalize-workflow-comments.mjs` | 16 | 671 B | Normalizes workflow comments used by upgrade maintenance. |
| `scripts/optional_renderer_smoke.mjs` | 110 | 4,185 B | Verifies optional renderer assets produce bounded SVG output. |
| `scripts/packaged_acceptance.mjs` | 214 | 8,239 B | Launches the release binary and exercises real WebView acceptance flows. |
| `scripts/phase0_baseline.mjs` | 80 | 2,468 B | Runs Phase 0/1 frontend and native performance baseline probes. |
| `scripts/purge_build_environment.mjs` | 210 | 8,000 B | Safely purges project build output and optionally rebuilds within existing ranges. |
| `scripts/reader_browser.mjs` | 396 | 27,204 B | Reader gate: position memory, folds, scroll-spy, find, keys, and links at desktop and phone viewports. |
| `scripts/render_commit_benchmark.mjs` | 22 | 667 B | Runs the opt-in rendered DOM commit benchmark. |
| `scripts/renderer_budget.mjs` | 89 | 3,858 B | Enforces explicit size budgets for embedded optional renderer assets and lazy chunks. |
| `scripts/report-upgrade-limits.mjs` | 13 | 1,031 B | Reports unresolved upstream upgrade constraints and dependency limits. |
| `scripts/selection_acceptance.mjs` | 54 | 1,609 B | Runs source/render selection contract acceptance suites. |
| `scripts/split_browser.mjs` | 497 | 27,119 B | Split view gate (pnpm smoke:split): real mouse drags, two-way mirror, linked scroll accuracy, themes, CRLF. |
| `scripts/sync-rust-minimum.mjs` | 11 | 812 B | Synchronizes the Rust manifest minimum with the selected stable toolchain. |
| `scripts/uninstall_smoke.mjs` | 204 | 8,853 B | Verifies installer uninstall cleanup on supported package paths. |
| `scripts/update-pnpm.mjs` | 55 | 2,141 B | Updates the active pnpm installation and verifies the resolved stable command. |
| `scripts/update-wcagate.mjs` | 40 | 1,431 B | Keeps WCAGate on github:imyourboyroy/WCAGate with no commit or tag pin so installs follow latest upstream. |
| `scripts/updater_config_audit.mjs` | 141 | 8,664 B | Audits updater metadata, signatures, URLs, and release configuration. |
| `scripts/upgrade-plan.mjs` | 104 | 4,510 B | Builds the reviewed dependency/toolchain upgrade plan. |
| `scripts/upgrade-process.mjs` | 13 | 453 B | Executes one resumable upgrade process step. |
| `scripts/upgrade-snapshot.mjs` | 56 | 2,714 B | Creates/restores project metadata snapshots for upgrade rollback. |
| `scripts/verify-release-manifest.mjs` | 185 | 8,179 B | Verifies release assets and the draft or published updater latest.json, including minisign signatures, before and after publication. |
| `scripts/verify-toolchains.mjs` | 16 | 1,001 B | Checks Node, pnpm, Rust, Cargo, and required toolchain compatibility. |
| `scripts/verify_dependencies.mjs` | 48 | 2,069 B | Runs the project dependency, security, build, accessibility, and native gates. |
| `scripts/visual_acceptance.mjs` | 77 | 2,479 B | Runs curated visual-editor unit/integration acceptance suites. |
| `scripts/wcag_browser.mjs` | 24 | 1,052 B | Starts the review fixture and runs the WCAGate browser evidence gate. |
| `scripts/workflow-comments.mjs` | 5 | 235 B | Maintains stable comments and metadata in GitHub workflows. |

### Tests and benchmarks

Test filenames map directly to the production contract they exercise. Benchmark files are opt-in and do not run in the normal suite.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `scripts/accessibility_audit.test.mjs` | 56 | 2,229 B | Focused regression tests for accessibility audit. |
| `scripts/android-versions.test.mjs` | 162 | 11,139 B | Focused regression tests for android versions. |
| `scripts/architecture_inventory.test.mjs` | 86 | 3,767 B | Regression test for architecture inventory line-ending and local-file filtering behavior. |
| `scripts/check-theme-contrast.test.mjs` | 115 | 5,287 B | Focused regression tests for check theme contrast. |
| `scripts/check-theme-parity.test.mjs` | 110 | 5,302 B | Focused regression tests for check theme parity. |
| `scripts/lib/process.test.mjs` | 21 | 1,568 B | Focused regression tests for process. |
| `scripts/lib/target.test.mjs` | 44 | 2,149 B | Focused regression tests for target. |
| `scripts/lib/updater-manifest.test.mjs` | 152 | 8,051 B | Focused regression tests for updater manifest. |
| `scripts/upgrade.test.mjs` | 126 | 7,948 B | Focused regression tests for upgrade. |
| `src/App.test.ts` | 104 | 4,853 B | Focused regression tests for App. |
| `src/components/AppMenuDrawer.test.ts` | 164 | 7,874 B | Focused regression tests for AppMenuDrawer. |
| `src/components/AppToolbar.test.ts` | 113 | 7,886 B | Focused regression tests for AppToolbar. |
| `src/components/BottomSheet.test.ts` | 29 | 1,213 B | Focused regression tests for BottomSheet. |
| `src/components/CommandPalette.test.ts` | 71 | 3,839 B | Focused regression tests for CommandPalette. |
| `src/components/ContextMenu.test.ts` | 106 | 4,020 B | Focused regression tests for ContextMenu. |
| `src/components/Dialog.test.ts` | 93 | 4,276 B | Focused regression tests for Dialog. |
| `src/components/DialogHeader.test.ts` | 22 | 1,122 B | Focused regression tests for DialogHeader. |
| `src/components/DocumentLoading.test.ts` | 24 | 1,137 B | Focused regression tests for DocumentLoading. |
| `src/components/DocumentSurface.test.ts` | 304 | 17,171 B | Focused regression tests for DocumentSurface. |
| `src/components/DocumentSwitcherSheet.test.ts` | 63 | 2,714 B | Focused regression tests for DocumentSwitcherSheet. |
| `src/components/DocumentTabs.test.ts` | 99 | 4,676 B | Focused regression tests for DocumentTabs. |
| `src/components/DropOverlay.test.ts` | 25 | 1,223 B | Focused regression tests for DropOverlay. |
| `src/components/EditorRibbon.test.ts` | 417 | 20,462 B | Focused regression tests for EditorRibbon. |
| `src/components/EmptyState.test.ts` | 22 | 1,337 B | Focused regression tests for EmptyState. |
| `src/components/ExternalLinkConfirm.test.ts` | 17 | 1,040 B | Focused regression tests for ExternalLinkConfirm. |
| `src/components/FileTree.test.ts` | 108 | 5,480 B | Focused regression tests for FileTree. |
| `src/components/InspectorSidebar.test.ts` | 124 | 5,244 B | Focused regression tests for InspectorSidebar. |
| `src/components/MarkdownEditor.test.ts` | 45 | 2,929 B | Focused regression tests for MarkdownEditor. |
| `src/components/MarkdownView.test.ts` | 2,163 | 78,933 B | Focused regression tests for MarkdownView. |
| `src/components/MediaPreview.test.ts` | 103 | 5,151 B | Focused regression tests for MediaPreview. |
| `src/components/OutlineList.test.ts` | 64 | 3,151 B | Focused regression tests for OutlineList. |
| `src/components/OutlineSheet.test.ts` | 43 | 1,818 B | Focused regression tests for OutlineSheet. |
| `src/components/QuickOpen.test.ts` | 93 | 4,588 B | Focused regression tests for QuickOpen. |
| `src/components/ReaderFullscreenBar.test.ts` | 84 | 4,059 B | Focused regression tests for ReaderFullscreenBar. |
| `src/components/ReaderShortcuts.test.ts` | 19 | 1,103 B | Focused regression tests for ReaderShortcuts. |
| `src/components/ReadingQuickControls.test.ts` | 35 | 1,790 B | Focused regression tests for ReadingQuickControls. |
| `src/components/RecentDocuments.test.ts` | 100 | 4,846 B | Focused regression tests for RecentDocuments. |
| `src/components/SettingsModal.test.ts` | 162 | 8,178 B | Focused regression tests for SettingsModal. |
| `src/components/Toast.test.ts` | 35 | 1,899 B | Focused regression tests for Toast. |
| `src/components/WelcomeScreen.test.ts` | 37 | 2,212 B | Focused regression tests for WelcomeScreen. |
| `src/components/WorkspaceSidebar.test.ts` | 113 | 6,130 B | Focused regression tests for WorkspaceSidebar. |
| `src/lib/acceptance-bridge.test.ts` | 96 | 3,622 B | Focused regression tests for acceptance bridge. |
| `src/lib/acceptance-selection.test.ts` | 53 | 2,241 B | Focused regression tests for acceptance selection. |
| `src/lib/android-chrome.test.ts` | 73 | 3,106 B | Focused regression tests for android chrome. |
| `src/lib/app-dialogs.svelte.test.ts` | 39 | 1,455 B | Focused regression tests for app dialogs.svelte. |
| `src/lib/app-dom.test.ts` | 88 | 3,716 B | Focused regression tests for app dom. |
| `src/lib/app-platform.test.ts` | 28 | 1,382 B | Focused regression tests for app platform. |
| `src/lib/app-settings-native.test.ts` | 80 | 2,958 B | Focused regression tests for app settings native. |
| `src/lib/app-settings.svelte.test.ts` | 101 | 4,855 B | Focused regression tests for app settings.svelte. |
| `src/lib/app-settings.test.ts` | 53 | 1,841 B | Focused regression tests for app settings. |
| `src/lib/app-startup.test.ts` | 215 | 9,437 B | Focused regression tests for app startup. |
| `src/lib/app-updater.test.ts` | 172 | 7,086 B | Focused regression tests for app updater. |
| `src/lib/app-utils.test.ts` | 38 | 1,790 B | Focused regression tests for app utils. |
| `src/lib/asset-drop.test.ts` | 34 | 966 B | Focused regression tests for asset drop. |
| `src/lib/asset-path.test.ts` | 28 | 1,214 B | Focused regression tests for asset path. |
| `src/lib/assistant-settings.test.ts` | 22 | 776 B | Focused regression tests for assistant settings. |
| `src/lib/back-guard.test.ts` | 106 | 3,833 B | Focused regression tests for back guard. |
| `src/lib/backlinks.test.ts` | 98 | 4,079 B | Focused regression tests for backlinks. |
| `src/lib/block-move.test.ts` | 186 | 7,310 B | Focused regression tests for block move. |
| `src/lib/block-selection.test.ts` | 30 | 1,445 B | Focused regression tests for block selection. |
| `src/lib/browser-settings.test.ts` | 26 | 881 B | Focused regression tests for browser settings. |
| `src/lib/command-registry.test.ts` | 110 | 5,377 B | Focused regression tests for command registry. |
| `src/lib/compatibility.test.ts` | 27 | 1,442 B | Focused regression tests for compatibility. |
| `src/lib/context-copy.test.ts` | 33 | 1,076 B | Focused regression tests for context copy. |
| `src/lib/cooperative.test.ts` | 103 | 3,519 B | Focused regression tests for cooperative. |
| `src/lib/csp-nonce.test.ts` | 13 | 495 B | Focused regression tests for csp nonce. |
| `src/lib/deferred-metrics.test.ts` | 43 | 1,941 B | Focused regression tests for deferred metrics. |
| `src/lib/details-edit.test.ts` | 34 | 1,632 B | Focused regression tests for details edit. |
| `src/lib/dialog-stack.test.ts` | 89 | 3,077 B | Focused regression tests for dialog stack. |
| `src/lib/document-diagnostics.test.ts` | 108 | 5,278 B | Focused regression tests for document diagnostics. |
| `src/lib/document-loading-controller.test.ts` | 96 | 3,657 B | Focused regression tests for document loading controller. |
| `src/lib/document-metrics.test.ts` | 52 | 1,684 B | Focused regression tests for document metrics. |
| `src/lib/document-opener.test.ts` | 149 | 7,193 B | Focused regression tests for document opener. |
| `src/lib/document-recovery-controller.test.ts` | 36 | 1,898 B | Focused regression tests for document recovery controller. |
| `src/lib/document-revision.test.ts` | 95 | 3,107 B | Focused regression tests for document revision. |
| `src/lib/document-store.test.ts` | 97 | 3,365 B | Focused regression tests for document store. |
| `src/lib/document-tab-revision.test.ts` | 129 | 4,121 B | Focused regression tests for document tab revision. |
| `src/lib/drop-state.test.ts` | 36 | 1,884 B | Focused regression tests for drop state. |
| `src/lib/fence.test.ts` | 34 | 1,503 B | Focused regression tests for fence. |
| `src/lib/find-state.test.ts` | 71 | 2,128 B | Focused regression tests for find state. |
| `src/lib/find.test.ts` | 124 | 5,268 B | Focused regression tests for find. |
| `src/lib/footnotes.test.ts` | 49 | 2,375 B | Focused regression tests for footnotes. |
| `src/lib/formatting.test.ts` | 52 | 2,514 B | Focused regression tests for formatting. |
| `src/lib/heading-collapse.test.ts` | 113 | 4,736 B | Focused regression tests for heading collapse. |
| `src/lib/html-sub-spans.test.ts` | 130 | 5,288 B | Focused regression tests for html sub spans. |
| `src/lib/image-editor.test.ts` | 93 | 4,874 B | Focused regression tests for image editor. |
| `src/lib/inert-media-html.test.ts` | 10 | 768 B | Focused regression tests for inert media html. |
| `src/lib/inserts.test.ts` | 149 | 7,437 B | Focused regression tests for inserts. |
| `src/lib/invoke-error.test.ts` | 49 | 1,470 B | Focused regression tests for invoke error. |
| `src/lib/ipc.test.ts` | 103 | 4,728 B | Focused regression tests for ipc. |
| `src/lib/keyed-list.test.ts` | 15 | 585 B | Focused regression tests for keyed list. |
| `src/lib/large-document-mount.test.ts` | 461 | 18,389 B | Focused regression tests for large document mount. |
| `src/lib/latest-task-queue.test.ts` | 46 | 1,840 B | Focused regression tests for latest task queue. |
| `src/lib/layout-policy-status.test.ts` | 70 | 2,660 B | Tests that status echoes stay quiet, real messages become fresh, and the fresh marker expires. |
| `src/lib/layout-policy.test.ts` | 79 | 4,252 B | Focused regression tests for layout policy. |
| `src/lib/library.svelte.test.ts` | 74 | 3,669 B | Focused regression tests for library.svelte. |
| `src/lib/library.test.ts` | 154 | 7,317 B | Focused regression tests for library. |
| `src/lib/line-ending-coords.codemirror.test.ts` | 35 | 1,282 B | Focused regression tests for line ending coords.codemirror. |
| `src/lib/line-ending-coords.test.ts` | 123 | 5,324 B | Focused regression tests for line ending coords. |
| `src/lib/link-editor.test.ts` | 46 | 2,083 B | Focused regression tests for link editor. |
| `src/lib/markdown-profile.test.ts` | 19 | 1,105 B | Focused regression tests for markdown profile. |
| `src/lib/markdown-tooltip.test.ts` | 21 | 1,062 B | Focused regression tests for markdown tooltip. |
| `src/lib/markdown-view-attachments.test.ts` | 124 | 5,483 B | Focused regression tests for markdown view attachments. |
| `src/lib/markdown-view-block-controls.test.ts` | 66 | 2,388 B | Focused regression tests for markdown view block controls. |
| `src/lib/markdown-view-decoration.test.ts` | 53 | 2,163 B | Focused regression tests for markdown view decoration. |
| `src/lib/markdown-view-dom-commit.benchmark.test.ts` | 72 | 2,638 B | Opt-in benchmark for markdown view dom commit. |
| `src/lib/markdown-view-dom-commit.test.ts` | 103 | 4,295 B | Focused regression tests for markdown view dom commit. |
| `src/lib/markdown-view-dom.test.ts` | 88 | 3,664 B | Focused regression tests for markdown view dom. |
| `src/lib/markdown-view-insertion.test.ts` | 47 | 1,964 B | Focused regression tests for markdown view insertion. |
| `src/lib/markdown-view-mermaid-theme.test.ts` | 85 | 3,691 B | Focused regression tests for markdown view mermaid theme. |
| `src/lib/markdown-view-render.test.ts` | 72 | 2,982 B | Focused regression tests for markdown view render. |
| `src/lib/markdown-view-rich-content.test.ts` | 58 | 2,478 B | Focused regression tests for markdown view rich content. |
| `src/lib/markdown-view-visual-editing.test.ts` | 123 | 4,981 B | Focused regression tests for markdown view visual editing. |
| `src/lib/media-asset-cache.test.ts` | 32 | 1,898 B | Focused regression tests for media asset cache. |
| `src/lib/media.test.ts` | 39 | 2,067 B | Focused regression tests for media. |
| `src/lib/paste.test.ts` | 87 | 3,627 B | Focused regression tests for paste. |
| `src/lib/phase0-performance.test.ts` | 127 | 4,561 B | Focused regression tests for phase0 performance. |
| `src/lib/phase0-selection-contract.test.ts` | 105 | 4,962 B | Focused regression tests for phase0 selection contract. |
| `src/lib/project-links.test.ts` | 11 | 571 B | Focused regression tests for project links. |
| `src/lib/radio-group.test.ts` | 25 | 1,011 B | Focused regression tests for radio group. |
| `src/lib/raw-view-position.test.ts` | 39 | 1,439 B | Focused regression tests for raw view position. |
| `src/lib/reader-keys.test.ts` | 91 | 5,300 B | Focused regression tests for reader keys. |
| `src/lib/reader-session.test.ts` | 391 | 16,697 B | Focused regression tests for reader session. |
| `src/lib/reader-state.test.ts` | 54 | 1,960 B | Focused regression tests for reader state. |
| `src/lib/reading-metrics.test.ts` | 73 | 3,475 B | Focused regression tests for reading metrics. |
| `src/lib/reading-position.test.ts` | 99 | 4,600 B | Focused regression tests for reading position. |
| `src/lib/reading-prefs.test.ts` | 126 | 5,223 B | Focused regression tests for reading prefs. |
| `src/lib/reading-store.test.ts` | 101 | 4,507 B | Focused regression tests for reading store. |
| `src/lib/recent-documents.test.ts` | 79 | 4,001 B | Focused regression tests for recent documents. |
| `src/lib/reference-editor.test.ts` | 87 | 3,913 B | Focused regression tests for reference editor. |
| `src/lib/relative-time.test.ts` | 24 | 985 B | Focused regression tests for relative time. |
| `src/lib/render-controller.test.ts` | 134 | 5,028 B | Focused regression tests for render controller. |
| `src/lib/render-guard.test.ts` | 10 | 425 B | Focused regression tests for render guard. |
| `src/lib/rendered-find.test.ts` | 97 | 4,102 B | Focused regression tests for rendered find. |
| `src/lib/rendered-frame.test.ts` | 221 | 10,987 B | Focused regression tests for rendered frame. |
| `src/lib/rendered-pane-contract.test.ts` | 21 | 870 B | Focused regression tests for rendered pane contract. |
| `src/lib/rendered-snapshot-cache.test.ts` | 98 | 3,820 B | Focused regression tests for rendered snapshot cache. |
| `src/lib/rich-visual-edit.test.ts` | 105 | 5,037 B | Focused regression tests for rich visual edit. |
| `src/lib/safe-image.test.ts` | 42 | 1,691 B | Focused regression tests for safe image. |
| `src/lib/selection-bridge.test.ts` | 74 | 2,427 B | Focused regression tests for selection bridge. |
| `src/lib/selection-highlight.test.ts` | 51 | 2,338 B | Focused regression tests for selection highlight. |
| `src/lib/shell-selection.test.ts` | 36 | 1,526 B | Focused regression tests for shell selection. |
| `src/lib/slash.test.ts` | 113 | 5,833 B | Focused regression tests for slash. |
| `src/lib/sliced-pipeline.test.ts` | 149 | 7,292 B | Focused regression tests for sliced pipeline. |
| `src/lib/source-completions.test.ts` | 60 | 2,746 B | Focused regression tests for source completions. |
| `src/lib/source-context.test.ts` | 57 | 2,700 B | Focused regression tests for source context. |
| `src/lib/source-history.test.ts` | 54 | 2,718 B | Focused regression tests for source history. |
| `src/lib/source-map.test.ts` | 521 | 25,495 B | Focused regression tests for source map. |
| `src/lib/source-patch.test.ts` | 67 | 2,402 B | Focused regression tests for source patch. |
| `src/lib/source-selection-index.test.ts` | 76 | 3,289 B | Focused regression tests for source selection index. |
| `src/lib/source-sync.test.ts` | 62 | 2,000 B | Focused regression tests for source sync. |
| `src/lib/source-viewport.test.ts` | 33 | 1,201 B | Focused regression tests for source viewport. |
| `src/lib/spellcheck.test.ts` | 27 | 917 B | Focused regression tests for spellcheck. |
| `src/lib/split-link.svelte.test.ts` | 47 | 1,739 B | Focused regression tests for split link.svelte. |
| `src/lib/split-scroll-link.test.ts` | 234 | 9,509 B | Focused tests for Split view linked scrolling (anchoring, ownership, echo, toggle, geometry changes). |
| `src/lib/status-line.test.ts` | 50 | 1,889 B | Focused regression tests for status line. |
| `src/lib/status-message.test.ts` | 30 | 1,564 B | Focused regression tests for status message. |
| `src/lib/tab-history.test.ts` | 70 | 2,667 B | Focused regression tests for tab history. |
| `src/lib/table-edit.test.ts` | 92 | 4,938 B | Focused regression tests for table edit. |
| `src/lib/task-scheduler.test.ts` | 101 | 3,628 B | Focused regression tests for task scheduler. |
| `src/lib/themes.test.ts` | 85 | 3,657 B | Focused regression tests for themes. |
| `src/lib/toc.test.ts` | 33 | 1,646 B | Focused regression tests for toc. |
| `src/lib/types.test.ts` | 9 | 290 B | Focused regression tests for types. |
| `src/lib/updater.test.ts` | 173 | 7,375 B | Focused regression tests for updater. |
| `src/lib/view-labels.test.ts` | 10 | 445 B | Focused regression tests for view labels. |
| `src/lib/view-mode.test.ts` | 72 | 2,677 B | Focused regression tests for view mode. |
| `src/lib/view-state.test.ts` | 89 | 3,742 B | Focused regression tests for view state. |
| `src/lib/visual-draft.test.ts` | 31 | 784 B | Focused regression tests for visual draft. |
| `src/lib/visual-edit.test.ts` | 58 | 2,790 B | Focused regression tests for visual edit. |
| `src/lib/visual-editor-contract.test.ts` | 54 | 1,599 B | Focused regression tests for visual editor contract. |
| `src/lib/visual-structure.test.ts` | 125 | 4,190 B | Focused regression tests for visual structure. |
| `src/lib/visual-text-transaction.test.ts` | 72 | 2,227 B | Focused regression tests for visual text transaction. |
| `src/lib/window-title.test.ts` | 22 | 881 B | Focused regression tests for window title. |

### Configuration, workflows, and project documents

These files define toolchains, dependency graphs, packaging, permissions, CI, and the human-facing project contract.

| File | Lines | Bytes | Summary |
| --- | ---: | ---: | --- |
| `.github/workflows/ci.yml` | 186 | 5,509 B | Quality, security, cross-platform build, and test automation. |
| `.github/workflows/release.yml` | 459 | 22,092 B | Signed six-family release build, publication, and post-publication verification. |
| `.gitignore` | 85 | 1,061 B | Generated output, local credentials, runtime state, and continuity-file boundaries. |
| `IMPLEMENTATION_STATUS.md` | 1,170 | 85,458 B | Current implementation checkpoint and evidence summary. |
| `LICENSE` | 21 | 1,086 B | MIT license text. |
| `README.md` | 246 | 21,843 B | Published user/developer guide for installation, usage, commands, releases, and limitations. |
| `SECURITY.md` | 110 | 6,897 B | Security model, audit findings, upstream advisories, and unresolved platform boundaries. |
| `docs/PHASE-0-PERFORMANCE.md` | 137 | 6,049 B | Phase 0 performance matrix, baseline, budgets, and evidence limits. |
| `docs/PHASE-1-PERFORMANCE.md` | 139 | 7,889 B | Phase 1 optimization results, deltas, and remaining packaged gates. |
| `mobile_todo.md` | 105 | 6,304 B | Android/mobile product contract, workstreams, non-goals, and acceptance gates. |
| `package.json` | 140 | 5,894 B | Frontend package metadata, dependency versions, and maintenance/build scripts. |
| `pnpm-lock.yaml` | 4,154 | 137,071 B | Resolved JavaScript dependency graph. |
| `pnpm-workspace.yaml` | 6 | 267 B | pnpm workspace and build-approval configuration. |
| `rust-toolchain.toml` | 6 | 235 B | Stable Rust channel and rustfmt/Clippy component selection. |
| `src-tauri/Cargo.lock` | 5,675 | 136,753 B | Resolved Rust dependency graph. |
| `src-tauri/Cargo.toml` | 114 | 4,111 B | Rust package metadata, compiler floor, Tauri dependencies, and native features. |
| `src-tauri/capabilities/default.json` | 23 | 565 B | Explicit webview permissions and command capabilities. |
| `src-tauri/tauri.conf.json` | 103 | 3,523 B | Default Tauri window, bundle, CSP, file association, and updater configuration. |
| `src-tauri/tauri.release.conf.json` | 6 | 107 B | Release-only signing and updater overlay configuration. |
| `tsconfig.json` | 24 | 697 B | TypeScript compiler configuration for Svelte and native-aligned types. |
| `vite.config.ts` | 64 | 2,203 B | Vite/Rolldown entry, lazy chunk, alias, and production build configuration. |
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
