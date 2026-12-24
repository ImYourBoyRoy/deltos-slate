import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: cli } = parseArgs({
  args: process.argv.slice(2),
  options: { root: { type: 'string' }, check: { type: 'boolean', default: false }, debug: { type: 'boolean', default: false } },
  strict: false,
});
const rootOverride = typeof cli.root === 'string' ? cli.root : undefined;
const root = rootOverride ? path.resolve(rootOverride) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const architecturePath = path.join(root, 'ARCHITECTURE.md');
const generatedStart = '<!-- BEGIN GENERATED FILE INVENTORY -->';
const generatedEnd = '<!-- END GENERATED FILE INVENTORY -->';
const sourceRoots = ['src', 'src-tauri/src', 'scripts'];
const keyFiles = [
  'README.md',
  'mobile_todo.md',
  'IMPLEMENTATION_STATUS.md',
  'SECURITY.md',
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.config.ts',
  'rust-toolchain.toml',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/tauri.conf.json',
  'src-tauri/tauri.release.conf.json',
  'src-tauri/capabilities/default.json',
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  '.gitignore',
  'docs/PHASE-0-PERFORMANCE.md',
  'docs/PHASE-1-PERFORMANCE.md',
  'LICENSE',
];

const summaries = new Map(Object.entries({
  'src/App.svelte': 'Stateful shell authority for tabs, modes, selection, lifecycle, commands, conflicts, recovery, and UI orchestration.',
  'src/main.ts': 'Svelte/Tauri application bootstrap and root mount.',
  'scripts/globals.d.ts': 'Ambient window globals read by browser acceptance scripts for script type-checking.',
  'src-tauri/src/drag_open.rs': 'Drag-to-open: classifies dropped paths, sends the webview a path-free `drag-state`, and on drop issues one-use document/workspace grants (`drop-open`) while image drops keep the `asset-drop` flow.',
  'src-tauri/src/display_path.rs': 'Human-facing path text: strips Windows verbatim prefixes for UI and shell integrations.',
  'src-tauri/src/settings.rs': 'Rust-owned settings and recent-documents commands with fixed keys, schemas, size caps, and legacy-store migration.',
  'src-tauri/src/reading_state.rs': 'Rust-owned bounded LRU of per-document reading position, folded sections, and last-opened time, with validated atomic persistence.',
  'src-tauri/src/watch.rs': 'Trailing-edge debouncer that coalesces filesystem watcher event bursts into one action.',
  'src/components/AppDialogs.svelte': 'Application dialogs (settings, about, conflict, recovery, update) composed from the shared Dialog component.',
  'src/components/Dialog.svelte': 'Reusable native dialog element with stack-aware Escape, focus restore, and modal inertness.',
  'src/lib/app-dialogs.svelte.ts': 'Reactive dialog state: which application dialogs are open and the data each needs.',
  'src/lib/app-dom.ts': 'Single home for shell reads of child DOM state (dirty blocks, map-id lookups, pane roots).',
  'src/lib/app-platform.ts': 'Platform helpers returning outcomes: external URLs, clipboard, and motion preference.',
  'src/lib/app-settings.svelte.ts': 'Reactive settings store with change-driven persistence through typed native commands.',
  'src/lib/app-startup.ts': 'Startup sequencing: parallel native event registration, settings load, and startup path opening.',
  'src/lib/app-updater.svelte.ts': 'Reactive updater controller wrapping update checks, dismissal, and install progress.',
  'src/lib/backlinks.svelte.ts': 'Keyed backlinks loader with stale-result protection for the inspector.',
  'src/lib/command-registry.ts': 'Single command registry feeding the palette, native menu events, and keyboard shortcuts.',
  'src/lib/deferred-metrics.svelte.ts': 'Debounced document metrics so large edits do not recount on every keystroke.',
  'src/lib/dialog-stack.svelte.ts': 'Dialog stack that decides which layer Escape and focus restoration apply to.',
  'src/lib/document-loading-controller.svelte.ts': 'Loading-state controller for document open and render with mount-wait timeout.',
  'src/lib/document-opener.ts': 'One document-open pipeline with a single history policy for files, links, tree items, and search hits.',
  'src/lib/document-store.svelte.ts': 'Reactive tab and document store holding raw tab state, active tab, and navigation history.',
  'src/lib/document-surface.ts': 'Typed model and actions contracts between the shell and DocumentSurface.',
  'src/lib/find-state.svelte.ts': 'Find-in-document state derived from the authoritative source.',
  'src/lib/keyed-list.ts': 'Collision-free keyed-each key builder for lists with repeating identities.',
  'src/lib/markdown-view-attachments.ts': 'Post-mount attachments for the rendered pane: anchors, lazy media, copy buttons, diagrams, delegated links.',
  'src/lib/markdown-view-rendered-selection.ts': 'Delegated rendered-pane pointer, focus, and selection bridge.',
  'src/lib/markdown-view-visual-blocks.ts': 'Delegated visual block editing with lazily created per-block draft state.',
  'src/lib/shell-selection.svelte.ts': 'Cross-pane selection state owned by the shell: source caret, hovered block, selected block.',
  'src/lib/status-line.svelte.ts': 'Status-line message constants and sticky-message policy.',
  'src/lib/drop-state.ts': 'Drag-to-open view state: parses the native count-only `drag-state` payload and decides the drop prompt text and tone.',
  'src/lib/window-title.ts': 'Native window title text: "Document title — Markdown Desktop" with a leading bullet while unsaved.',
  'src/lib/status-message.ts': 'Shared status-message semantics: tone classification and which messages deserve a visible toast (desktop toast; phone snackbar shares the chatter filter).',
  'src/lib/view-state.svelte.ts': 'Reactive view-mode state with persisted startup preference.',
  'src/styles/dialog.css': 'Native dialog host styling, backdrop, and top-layer resets.',
  'src/test-support.ts': 'Test helper that narrows optional fixtures without non-null assertions.',
  'src/styles.css': 'Global style entry point importing the split stylesheet modules.',
  'src/vite-env.d.ts': 'Vite environment and asset type declarations.',
  'src/components/AppToolbar.svelte': 'Top application toolbar, document identity, navigation, and primary actions.',
  'src/components/AssistantPanel.svelte': 'Deferred assistant surface and provider-status UI; no provider calls by default.',
  'src/components/CommandPalette.svelte': 'Command-palette dialog and filtered command presentation.',
  'src/components/ContextMenu.svelte': 'Themed rendered/source context menu surface.',
  'src/components/DocumentSurface.svelte': 'Composes rendered document and lazy source-editor panes with shared selection callbacks.',
  'src/components/DocumentLoading.svelte': 'Accessible two-phase document-open and preview-mount loading surface.',
  'src/components/DocumentTabs.svelte': 'Document tab strip, active state, close affordances, and tab navigation events.',
  'src/components/EditorRibbon.svelte': 'Editing ribbon actions for formatting, insertion, block movement, and review controls.',
  'src/components/FileTree.svelte': 'Accessible bounded workspace file-tree rendering.',
  'src/components/InspectorSidebar.svelte': 'Outline, links, issues, and properties inspector panels.',
  'src/components/OutlineList.svelte': 'Outline rows with scroll-spy current-location marking, mountable in the inspector or a phone sheet.',
  'src/components/ReaderRuntime.svelte': 'Renderless bridge that runs one reader session per document: position memory, folds, progress, find painting, and reader keys.',
  'src/components/ReaderShortcuts.svelte': 'Dialog listing the single-key reader shortcuts and how to turn them off.',
  'src/components/MarkdownEditor.svelte': 'Lazy CodeMirror adapter with source changes, selections, Find, and coordinate conversion.',
  'src/components/MarkdownView.svelte': 'Rendered Markdown DOM, mapped selection, visual editing, drag/drop, and rich-content enhancement lifecycle.',
  'src/components/MediaPreview.svelte': 'Accessible image, video, embed, and diagram lightbox with outside-click, Escape, close, and bounded zoom controls.',
  'src/components/RecentDocuments.svelte': 'Recent-document list with per-item removal, clear-history, and open actions.',
  'src/components/ReaderFullscreenBar.svelte': 'Renderer-focused fullscreen controls with independent sidebar toggles and reversible exit.',
  'src/components/DialogHeader.svelte': 'Title row for confirmation and information dialogs: one sentence-case heading, optional status icon, optional icon close button.',
  'src/components/EmptyState.svelte': 'Shared quiet empty/error state: icon, one-line title, optional detail and action; no card or illustration.',
  'src/components/ExternalLinkConfirm.svelte': 'Confirmation dialog before opening an unencrypted (http:) document link in the default browser.',
  'src/components/DropOverlay.svelte': 'Calm full-window overlay ("Drop to open") shown during a file drag; pointer-transparent and counts-only.',
  'src/components/Toast.svelte': 'Desktop toast for newsworthy status messages (via src/lib/status-message); the status bar stays the live region.',
  'src/components/WelcomeScreen.svelte': 'Desktop welcome: mark, one primary action, recent documents, and keyboard hints as quiet text.',
  'src/components/SettingsModal.svelte': 'Settings dialog for profile, compatibility, editing, assets, and application preferences.',
  'src/components/UpdateBanner.svelte': 'Signed-update status and install confirmation banner.',
  'src/components/WorkspaceSidebar.svelte': 'Workspace open/scan controls, removable/clearable recent documents, search, and file navigation sidebar.',
  'src/styles/app-shell.css': 'Application shell layout, panes, toolbar, tabs, dialogs, menus, and shared visual tokens.',
  'src/styles/chrome.css': 'Desktop chrome scales (type, spacing, motion, radius, elevation) plus toolbar crumbs, tabs, status bar, toast, find bar, edge handles, welcome, empty state, loading, palette, and context menu styling.',
  'src/styles/assistant-panel.css': 'Assistant panel styling.',
  'src/styles/editor-ribbon.css': 'Editor ribbon and formatting control styling.',
  'src/styles/file-tree.css': 'Workspace file-tree styling.',
  'src/styles/inspector.css': 'Inspector sidebar styling.',
  'src/styles/library.css': 'Library styles: Quick Open rows, tree pin stars, sort menu, Pinned and Recent groups, with phone sizing.',
  'src/styles/reader-features.css': 'Reader feature styles: progress hairline, continue chip, heading folds, find highlights, and shortcut list.',
  'src/styles/markdown-editor.css': 'CodeMirror/source-editor styling.',
  'src/styles/markdown-view.css': 'Rendered Markdown, mapped decorations, visual editing, and rich-content styling.',
  'src/styles/media-preview.css': 'Zoomable image, video, embed, and diagram preview dialog styling with responsive and reduced-motion behavior.',
  'src/styles/recent-documents.css': 'Recent-document list styling.',
  'src/styles/reader-fullscreen.css': 'Reader-focused fullscreen shell, sidebar controls, and responsive focus-bar styling.',
  'src/styles/update-banner.css': 'Update banner styling.',
  'src/styles/tokens.css': 'Non-colour design tokens, derived tints and aliases, reading-preference defaults, and ::selection.',
  'src/styles/themes.css': 'Theme catalogue: one colour-token block per html[data-theme] id (plus live swatch previews) and Graphviz recolouring.',
  'src/styles/fonts.css': 'Bundled Literata and Atkinson Hyperlegible @font-face rules (local woff2, font-display swap, no network).',
  'src/styles/settings-appearance.css': 'Settings theme picker, segmented controls, typeface options, text-size slider and live reading preview.',
  'src/lib/themes.ts': 'Theme catalogue (ids, labels, groups, legacy ids), applying a theme, and the theme-color meta.',
  'src/lib/reading-options.ts': 'Reading-preference vocabulary, defaults, normalisation of untrusted values, and CSS-variable mapping.',
  'src/lib/reading-prefs.svelte.ts': 'Reading-preference store: applies --reader-* variables, persists natively, and mirrors for pre-paint.',
  'src/lib/radio-group.ts': 'Keyboard model (arrows, Home, End, wrap, RTL) shared by the Settings radio groups.',
  'src/components/ThemePicker.svelte': 'Accessible theme radiogroup with live swatch previews, grouped Light, Dark and High contrast.',
  'src/components/ReadingSettings.svelte': 'Settings Reading section: typeface, size, spacing, column width, justify and a live preview.',
  'src/components/ReadingQuickControls.svelte': 'Drop-in text-size stepper for the Read-mode overflow menu and phone reader sheet.',
  'src/components/SegmentedControl.svelte': 'Generic accessible segmented radio control used by the reading settings.',
  'scripts/check-theme-contrast.mjs': 'WCAG 2.2 AA contrast gate over every theme in themes.css (AAA text for high-contrast themes).',
  'scripts/check-theme-parity.mjs': 'Cross-checks theme ids, labels, tokens, pre-paint script, Rust validation, docs and bundled fonts.',

  'src/lib/acceptance-app-support.ts': 'Shared app-facing callbacks and helpers used by packaged acceptance probes.',
  'src/lib/acceptance-app.ts': 'Acceptance-probe orchestration through the real application shell.',
  'src/lib/acceptance-bridge.ts': 'Browser/native acceptance bridge and deterministic probe state.',
  'src/lib/acceptance-input.ts': 'Synthetic keyboard, pointer, composition, and DOM input helpers.',
  'src/lib/acceptance-runner-types.ts': 'Types shared by acceptance runners and probe steps.',
  'src/lib/acceptance-runner.ts': 'Reusable acceptance step runner and reporting.',
  'src/lib/acceptance-selection.ts': 'Selection-specific acceptance probes and exact source/render assertions.',
  'src/lib/app-settings.ts': 'Typed persisted application settings with native and browser fallback boundaries.',
  'src/lib/app-shell.ts': 'Shared shell contracts, tab construction, and source-map selection helpers.',
  'src/lib/app-utils.ts': 'Cross-platform Markdown association/path helpers and safe export escaping.',
  'src/lib/asset-drop.ts': 'Pure planning for dropped-asset insertion and grant handling.',
  'src/lib/asset-path.ts': 'Asset-folder normalization and safe relative asset path helpers.',
  'src/lib/assistant-settings.ts': 'Assistant preference types and persisted setting helpers.',
  'src/lib/block-move.ts': 'Source-preserving mapped block movement and valid target calculation.',
  'src/lib/block-selection.ts': 'Rendered block selection and source-span selection helpers.',
  'src/lib/browser-settings.ts': 'Safe local browser-preview setting persistence.',
  'src/lib/clipboard.ts': 'Lazy clipboard conversion boundary for HTML, text, and image data.',
  'src/lib/compatibility.ts': 'Compatibility-target issue filtering and calm status summaries.',
  'src/lib/context-copy.ts': 'Context-menu copy resolution for rendered, source, and complete-document content.',
  'src/lib/details-edit.ts': 'Safe source patching for HTML details-summary visual edits.',
  'src/lib/document-diagnostics.ts': 'Idle-safe local Markdown diagnostics plus filesystem/reference issue merge helpers.',
  'src/lib/document-metrics.ts': 'Bounded document size, line, and character metrics.',
  'src/lib/document-loading.ts': 'Generation-guarded loading phases and human-readable document-size formatting.',
  'src/lib/document-recovery-controller.ts': 'Serialized, bounded-latency recovery snapshots and shutdown draining.',
  'src/lib/inert-media-html.ts': 'Deactivation of browser resource attributes before rendered HTML mounting.',
  'src/lib/media-asset-cache.ts': 'Bounded media reuse with coalesced requests and retryable failures.',
  'src/lib/document-revision.ts': 'Source/render revision tuple, mapping-source selection, and stale-map guards.',
  'src/lib/document-tab-revision.ts': 'Pure tab transitions for source edits, render completion, snapshots, and visual history.',
  'src/lib/fence.ts': 'Fenced-code context and body extraction helpers.',
  'src/lib/find.ts': 'Document Find matching and source-map projection to rendered IDs.',
  'src/lib/formatting.ts': 'Source-range formatting actions and bounded text-edit results.',
  'src/lib/html-sub-spans.ts': 'Source-aware HTML sub-span extraction for mapped rendered content.',
  'src/lib/image-editor.ts': 'Source-preserving direct-image property parsing and safe layout serialization.',
  'src/lib/inserts.ts': 'Source-preserving Markdown insertion, image, heading, and block helpers.',
  'src/lib/invoke-error.ts': 'Typed normalization of Tauri invoke errors and scan-depth input.',
  'src/lib/ipc.ts': 'Typed frontend/native command wrappers and opaque grant/document boundaries.',
  'src/lib/latest-task-queue.ts': 'Single-flight latest-request queue with stale-key invalidation.',
  'src/lib/link-editor.ts': 'Source-preserving direct, shared-reference, and constrained raw-HTML link property editing.',
  'src/lib/line-ending-coords.ts': 'CRLF/LF and UTF-16/UTF-8 coordinate conversion at the editor boundary.',
  'src/lib/large-document-mount.ts': 'Time-sliced progressive mounting of trusted rendered HTML: first screenful at once, content-visibility chunk wrappers, sliced source-map attach, mount-progress signal.',
  'src/lib/task-scheduler.ts': 'Task-yield primitive (scheduler.yield / postTask / MessageChannel) and time-budget slices for main-thread work.',
  'src/lib/cooperative.ts': 'Generator-based cooperative execution: sync and time-sliced drivers, plus a yielding stable merge sort.',
  'src/lib/mapped-element-index.ts': 'Rendered-DOM element index and length/interval-sorted selection entries, built synchronously or in time slices.',
  'src/lib/markdown-profile.ts': 'Markdown profile and diagram capability policy.',
  'src/lib/markdown-tooltip.ts': 'Delayed accessible tooltip state and content helpers.',
  'src/lib/markdown-view-block-editing.ts': 'Rendered block editing and source-patch adapters.',
  'src/lib/markdown-view-block-controls.ts': 'Rendered block grip, delete, drag-preview, keyboard-move, and drop-target lifecycle.',
  'src/lib/markdown-view-decoration.ts': 'Rendered selection, hover, and mapped DOM decoration helpers.',
  'src/lib/markdown-view-dom-commit.ts': 'Guarded full and incremental rendered DOM commit planning.',
  'src/lib/markdown-view-dom.ts': 'Rendered DOM lookup, mapping, selection, and coordinate helpers.',
  'src/lib/markdown-view-insertion.ts': 'Rendered insertion-zone and visual insertion behavior.',
  'src/lib/markdown-view-render.ts': 'Rendered view enhancement/render adapter orchestration.',
  'src/lib/markdown-view-rich-content.ts': 'Lazy image, diagram, math, and rich-content enhancement.',
  'src/lib/media-preview.ts': 'Display-only media preview types and bounded zoom-step helpers.',
  'src/lib/media.ts': 'Validated local/direct/provider media insertion, embed normalization, and source-safe reference policy.',
  'src/lib/markdown-view-visual-editing.ts': 'Visual-edit lifecycle, caret, composition, and source-patch callbacks.',
  'src/lib/mermaid-runtime.ts': 'Lazy Mermaid runtime facade used by the optional renderer build.',
  'src/lib/split-scroll-link.ts': 'Split view linked scrolling: source-map anchored two-pane alignment with input ownership, echo guard, and end blending.',
  'src/lib/split-scroll-link.test.ts': 'Focused tests for Split view linked scrolling (anchoring, ownership, echo, toggle, geometry changes).',
  'src/lib/split-link.svelte.ts': 'Persisted Link scrolling preference store (setting splitLinkScroll, default on).',
  'src/lib/paste.ts': 'Semantic clipboard/import conversion and safe Markdown normalization.',
  'src/lib/performance.ts': 'Opt-in low-overhead counters and timing spans without source/path recording.',
  'src/lib/recent-documents.ts': 'Bounded recent-path normalization, recency ordering, and safe history removal.',
  'src/lib/render-controller.ts': 'Render generations, latest-only coalescing, debounce, stale guards, snapshots, and recovery callbacks.',
  'src/lib/render-guard.ts': 'Pure source/generation equality guard for accepted render results.',
  'src/lib/rendered-pane-contract.ts': 'Rendered-pane editing and interaction contract helpers.',
  'src/lib/rendered-snapshot-cache.ts': 'Bounded reuse/restoration of already-produced rendered snapshots.',
  'src/lib/rendered-frame.ts': 'Decoder and fixture encoder for the binary MDRF rendered-output IPC frame (header JSON, raw HTML, columnar source map).',
  'src/lib/span-table.ts': 'Typed-array span table with lazy MappedSpan materialisation and id/range/kind queries shared by packed and array-backed source maps.',
  'src/lib/reference-editor.ts': 'Shared Markdown reference-definition discovery and bounded occurrence/definition transactions.',
  'src/lib/rich-visual-edit.ts': 'Rich rendered element visual-edit planning and source replacement.',
  'src/lib/safe-image.ts': 'Safe image source and rendered-image policy helpers.',
  'src/lib/selection-bridge.ts': 'Exact bidirectional rendered/source selection projection against current maps.',
  'src/lib/selection-highlight.ts': 'Non-mutating rendered text-range highlighting with safe fallback.',
  'src/lib/slash.ts': 'Slash-command availability, parsing, and source insertion helpers.',
  'src/lib/source-completions.ts': 'Context-aware source completion contexts for commands, anchors, references, paths, fences, HTML, and words.',
  'src/lib/source-context.ts': 'Source-editor context target and map lookup helpers.',
  'src/lib/source-history.ts': 'Bounded source undo/redo history entries and append logic.',
  'src/lib/source-map.ts': 'Source-map range ownership, byte/character conversion, and mapped selection resolution.',
  'src/lib/source-patch.ts': 'Validated source-range patch application without whole-document reserialization.',
  'src/lib/source-selection-index.ts': 'Indexed source-map overlap queries for repeated selection projection.',
  'src/lib/source-sync.ts': 'CodeMirror change-range synchronization into authoritative source text.',
  'src/lib/spellcheck.ts': 'Local WebView spell-check attributes and bounded visual-editor exclusions.',
  'src/lib/tab-history.ts': 'Pure back/forward tab-history removal and replacement.',
  'src/lib/table-edit.ts': 'Safe GFM table selection context and source-preserving table edits.',
  'src/lib/toc.ts': 'Table-of-contents heading tree construction.',
  'src/lib/footnotes.ts': 'Restores footnote anchor ids and accessible names that sanitization drops from rendered footnotes.',
  'src/lib/heading-collapse.ts': 'View-only heading section folding for the rendered article (never written to the file).',
  'src/lib/reader-keys.ts': 'Single-key reader shortcut table, text-entry guards, chord handling, and scroll targets.',
  'src/lib/reader-session.ts': 'Per-document reader controller: restores and saves reading position, folds, scroll-spy, progress, and in-document links.',
  'src/lib/reader-state.svelte.ts': 'Shared reactive reader state (progress, active heading, fold counts) and the shell-facing reader API.',
  'src/lib/reader-test-layout.ts': 'Test-only fake layout so jsdom can exercise scroll, position, and fold geometry.',
  'src/lib/reading-metrics.ts': 'CJK-aware reading-time estimate and progress formatting from Markdown source.',
  'src/lib/reading-position.ts': 'Reading anchors (heading, block, offset) captured from and resolved against the rendered article.',
  'src/lib/library.ts': 'Pure library logic: tree sorting, Quick Open item building, fuzzy matching and highlight runs, and recent/pinned grouping.',
  'src/lib/library.svelte.ts': 'Library state: pinned files, tree sort preferences and the reopen-last-folder switch, with native pin and reopen wrappers.',
  'src/components/QuickOpen.svelte': 'Keyboard-first file switcher over pinned, recent and workspace files with highlighted fuzzy matches.',
  'src/components/WindowedList.svelte': 'Windowed list that builds only the rows near the viewport of a long list, with listitem positions, spacers and arrow-key navigation across the whole list.',
  'src/components/LibrarySortMenu.svelte': 'Sort menu for the workspace tree: name or modified, direction, and folders first.',
  'src/lib/reading-store.ts': 'Webview wrapper for the native reading-state store with a bounded browser fallback.',
  'src/lib/relative-time.ts': 'Short last-opened wording for the library ("12 min ago", "yesterday").',
  'src/lib/rendered-find.ts': 'CSS Custom Highlight painting of Find matches inside the rendered article.',
  'src/lib/types.ts': 'Shared frontend IPC, document, rendering, workspace, and diagnostics types.',
  'src/lib/updater.ts': 'Signed updater checks, retry-safe install lifecycle, readable notes, banner policy, and diagnostics.',
  'src/lib/view-mode.ts': 'Startup preference normalization, initial pane state, and active-mode visibility helpers.',
  'src/lib/csp-nonce.ts': 'Reads the host-injected style nonce so runtime <style> elements (CodeMirror) are not blocked by CSP.',
  'src/lib/source-viewport.ts': 'Registry of the mounted Raw editor scroll position (top source offset, reveal) for the shell.',
  'src/lib/raw-view-position.ts': 'Carries the reading place across a phone Rendered/Raw switch as an authored source offset.',
  'src/lib/view-labels.ts': 'User-facing names of the Rendered / Raw / Split view modes (one place to rename Raw back to Source).',
  'src/lib/visual-draft.ts': 'Visual draft state and bounded draft source patch helpers.',
  'src/lib/visual-editor-contract.ts': 'Shared rendered-block capability vocabulary for editing, properties, movement, deletion, and source escape hatches.',
  'src/lib/visual-edit.ts': 'Simple rendered block edit classification and Markdown serialization.',
  'src/lib/visual-structure.ts': 'Mapped heading/list/table structure editing patches.',
  'src/lib/visual-text-transaction.ts': 'Source-preserving visible-text transactions for rendered Markdown editing.',
  'src/lib/project-links.ts': 'Explicit HTTPS project, author, and Venmo links used by About/support actions.',

  'src-tauri/src/main.rs': 'Native process entry point delegating to the Tauri library.',
  'src-tauri/src/lib.rs': 'Tauri builder, plugin order, menus, command registration, and app lifecycle.',
  'src-tauri/src/model.rs': 'Shared native data models serialized across IPC.',
  'src-tauri/src/security.rs': 'Canonical path, grant, URL, asset, SVG, and capability security boundary.',
  'src-tauri/src/source_format.rs': 'Encoding, BOM, line-ending, final-newline, and atomic source-format preservation.',
  'src-tauri/src/markdown.rs': 'Comrak rendering, sanitization, diagnostics, metadata, and render orchestration.',
  'src-tauri/src/render_frame.rs': 'Binary MDRF IPC frame encoder: raw HTML, packed sourcepos attributes, and the columnar varint source map returned by render commands.',
  'src-tauri/src/markdown_source_map.rs': 'Source-map construction, byte ranges, mapped HTML metadata, and coordinate helpers.',
  'src-tauri/src/markdown_incremental.rs': 'Incremental Markdown block-cache invalidation and partial render planning.',
  'src-tauri/src/document_lint.rs': 'Filesystem/reference linting independent from the expensive render path.',
  'src-tauri/src/workspace_scan.rs': 'Bounded workspace traversal and Markdown descendant tree construction.',
  'src-tauri/src/asset_ops.rs': 'Native local/remote asset validation and filesystem operations.',
  'src-tauri/src/media_stream.rs': 'Document-owned opaque media grants and bounded native byte-range serving.',
  'src-tauri/src/reference_validation.rs': 'Comrak proof of a shared reference definition before source-range editing.',
  'scripts/media_privacy_browser.mjs': 'Real-browser initial-load and lazy-loading remote-media privacy regression gate.',
  'src-tauri/src/default_app.rs': 'Platform default-Markdown-application detection and registration helpers.',
  'src-tauri/src/assistant.rs': 'Deferred assistant/provider boundary and local provider lifecycle types.',
  'src-tauri/src/github_host_oracle.rs': 'GitHub README compatibility fixture/oracle implementation.',
  'src-tauri/src/acceptance.rs': 'Native acceptance fixture setup and probe command boundary.',
  'src-tauri/src/performance.rs': 'Opt-in native performance measurement commands.',
  'src-tauri/src/phase0_benchmark.rs': 'Native Phase 0 render/index benchmark harness.',
  'src-tauri/src/store.rs': 'Save, conflict, watcher, atomic-write, lifecycle orchestration, and domain reexports.',
  'src-tauri/src/store_types.rs': 'Native shared state, identifiers, errors, grants, and initialization.',
  'src-tauri/src/store_workspace.rs': 'Workspace open/refresh, indexing, search, scan depth, and tree commands.',
  'src-tauri/src/store_documents.rs': 'Document open/read/render and document record/recovery helpers.',
  'src-tauri/src/store_assets.rs': 'Asset resolution, staging, safe copy/link, and consolidation commands.',
  'src-tauri/src/store_paths.rs': 'Native pickers, one-use path grants, and bounded import reads.',
  'src-tauri/src/store_recovery.rs': 'Recovery snapshot save, list, restore, and discard lifecycle.',

  'scripts/accessibility_audit.mjs': 'Static accessibility and capability audit used by verification.',
  'scripts/align-typescript.mjs': 'Keeps supported TypeScript package lines aligned with the Svelte toolchain.',
  'scripts/app_lifecycle_browser.mjs': 'Runs the real browser lifecycle fixture for recovery, shutdown, preview, and save failure flows.',
  'scripts/android-icons.mjs': 'Renders the Android launcher, adaptive and splash artwork from the canonical icon.png into src-tauri/mobile-android/res (--check verifies it is current).',
  'src-tauri/src/mobile_chrome.rs': 'Android system chrome bridge: validates the page background colour and forwards it to the SystemChrome plugin (bar icon contrast, window colour, splash theme).',
  'src-tauri/src/remote_tls.rs': 'TLS root policy for outbound HTTPS clients: bundled webpki roots on Android (the platform verifier needs a JVM handle), platform defaults elsewhere.',
  'src/lib/android-chrome.ts': 'Android-only reporter that sends the shell background colour to native system chrome whenever the theme, meta theme-color or colour scheme changes.',
  'src/styles/mobile-dialogs.css': 'Phone dialog rules: safe-area bounds and the full-screen Settings page with 48px controls.',
  'scripts/android-versions.mjs': 'Pins the Android Gradle, AGP, Kotlin and AndroidX versions and idempotently patches the generated Android project.',
  'scripts/fixtures/split-fixture.html': 'Browser entry page for the Split view gate.',
  'scripts/fixtures/split-fixture.ts': 'Real-frame (Rust-rendered MDRF) fixture with simulated IPC and settings for the Split view gate.',
  'scripts/fixtures/split-probe.ts': 'In-page pane-position probe (source lines through the app source-map code) shared by the Split and landscape gates.',
  'scripts/lib/split-sample.mjs': 'Deterministic Markdown sample (marks, links, footnotes, lists, table, code) for the Split view gate.',
  'scripts/split_browser.mjs': 'Split view gate (pnpm smoke:split): real mouse drags, two-way mirror, linked scroll accuracy, themes, CRLF.',
  'scripts/fixtures/mobile-landscape-fixture.html': 'Browser entry page for the phone-landscape layout gate.',
  'scripts/fixtures/mobile-landscape-fixture.ts': 'Simulated-IPC fixture (document, image, recents, welcome mode) for the phone-landscape layout gate.',
  'scripts/fixtures/mobile-portrait-fixture.html': 'Browser entry page for the phone-portrait layout gate.',
  'scripts/fixtures/mobile-portrait-fixture.ts': 'Simulated-IPC fixture for the phone-portrait layout gate.',
  'scripts/mobile_landscape_browser.mjs': 'Playwright gate for the phone-landscape shell: chrome sizes, Split, drawers, insets, rotation round trip and desktop invariance.',
  'scripts/mobile_portrait_browser.mjs': 'Playwright gate for the phone-portrait shell: overflow, touch targets, single surface, drawers and desktop invariance.',
  'src-tauri/src/mobile_files.rs': 'Android/iOS storage adapter: bounded import of picked URIs to private working copies, name sanitizing, Save As export and stale-import cleanup.',
  'src/lib/layout-policy-status.ts': 'Marks the status bar message as fresh for a few seconds when real news arrives so phones can show it as a transient snackbar.',
  'src/lib/layout-policy-status.test.ts': 'Tests that status echoes stay quiet, real messages become fresh, and the fresh marker expires.',
  'src/lib/layout-policy.svelte.ts': 'Reactive layout state that publishes the regular/compact/short layout kind on the document element.',
  'src/lib/layout-policy.ts': 'Pure rules that classify the viewport as regular, compact (portrait phone) or short (landscape phone).',
  'src/styles/mobile-landscape.css': 'Phone-landscape shell styles: slim chrome, edge rails, single-row ribbon and compact welcome.',
  'src/styles/mobile-portrait.css': 'Phone-portrait shell styles: compact toolbar, scrolling tabs, stacked welcome and touch-sized controls.',
  'src/styles/mobile.css': 'Shared non-desktop shell styles: safe areas, overlay drawers, scrim and touch affordances.',
  'scripts/fixtures/mobile-document-fixture.html': 'Browser entry page for the phone document-surface gate.',
  'scripts/fixtures/mobile-document-fixture.ts': 'Simulated-IPC fixture for the phone document-surface gate (reading, welcome, find, edit handles).',
  'scripts/fixtures/reader-fixture.html': 'Browser entry page for the reader gate.',
  'scripts/fixtures/reader-fixture.ts': 'Simulated-IPC fixture for the reader gate (long document, reading-state store, footnotes, links).',
  'scripts/reader_browser.mjs': 'Reader gate: position memory, folds, scroll-spy, find, keys, and links at desktop and phone viewports.',
  'scripts/fixtures/mobile-edit-fixture.html': 'Browser entry page for the phone editing gate.',
  'scripts/fixtures/mobile-edit-fixture.ts': 'Simulated-IPC fixture for the phone editing gate (formatting bar, sheets, reader focus, media preview).',
  'scripts/lib/mobile-shell-gate.mjs': 'Shared Playwright helpers for the phone shell gates (viewports, sheets, drawers, overflow metrics).',
  'scripts/mobile_document_browser.mjs': 'Playwright gate for the phone document surface: reading metrics, welcome, find bar, block handles and desktop invariance.',
  'scripts/mobile_edit_browser.mjs': 'Playwright gate for the phone editing experience: docked formatting bar, command coverage, sheets, reader focus and media preview.',
  'src-tauri/src/mobile_intents.rs': 'Android Open-with and Share intake: validates intent batches, imports through mobile_files and queues documents for the webview.',
  'src/components/BottomSheet.svelte': 'Modal bottom sheet built on Dialog for phone secondary actions.',
  'src/components/DocumentSwitcherSheet.svelte': 'Phone sheet that lists, switches and closes open documents.',
  'src/components/Icon.svelte': 'Shared 24px outline icon set rendered as inline SVG.',
  'src/components/AppMenuDrawer.svelte': 'Phone app menu: left-edge drawer opened by the hamburger (open, reading/view, document, go-to and app actions).',
  'src/components/OutlineSheet.svelte': 'Phone Outline bottom sheet: the shared outline rows, current heading centred, closes before it navigates.',
  'src/lib/back-guard.ts': 'Holds a history entry while a phone drawer or sheet is open so system Back closes the topmost overlay.',
  'src/styles/mobile-document.css': 'Phone reading page, welcome, find bar and block-handle styles.',
  'src/styles/mobile-edit.css': 'Phone formatting bar, sheets, source editor, reader bar and media viewer styles.',
  'src/styles/mobile-files.css': 'Phone styling for the Recent bottom sheet.',
  'src/styles/mobile-shell.css': 'Phone app bar, bottom bar, drawers and sheet-list styles.',
  'scripts/architecture_inventory.mjs': 'Generates and checks this architecture file inventory from the current tree.',
  'scripts/architecture_inventory.test.mjs': 'Regression test for architecture inventory line-ending and local-file filtering behavior.',
  'scripts/block_drag_browser.mjs': 'Runs an isolated headless Chromium mouse drag against the rendered block handle.',
  'scripts/build_app.mjs': 'Stages platform-specific portable and installable application artifacts.',
  'scripts/build_optional_renderers.mjs': 'Builds Mermaid and other optional renderer assets outside the startup graph.',
  'scripts/full_upgrade.mjs': 'Runs the explicit reversible stable dependency/toolchain/CI upgrade workflow.',
  'scripts/generate_github_fixtures.mjs': 'Generates pinned GitHub README compatibility fixtures.',
  'scripts/github_host_oracle.mjs': 'Runs the GitHub-host fixture/oracle verification command.',
  'scripts/native_smoke.mjs': 'Runs native command and packaged-runtime smoke checks.',
  'scripts/normalize-workflow-comments.mjs': 'Normalizes workflow comments used by upgrade maintenance.',
  'scripts/optional_renderer_smoke.mjs': 'Verifies optional renderer assets produce bounded SVG output.',
  'scripts/renderer_budget.mjs': 'Enforces explicit size budgets for embedded optional renderer assets and lazy chunks.',
  'scripts/packaged_acceptance.mjs': 'Launches the release binary and exercises real WebView acceptance flows.',
  'scripts/wcag_browser.mjs': 'Starts the review fixture and runs the WCAGate browser evidence gate.',
  'scripts/phase0_baseline.mjs': 'Runs Phase 0/1 frontend and native performance baseline probes.',
  'scripts/purge_build_environment.mjs': 'Safely purges project build output and optionally rebuilds within existing ranges.',
  'scripts/render_commit_benchmark.mjs': 'Runs the opt-in rendered DOM commit benchmark.',
  'scripts/report-upgrade-limits.mjs': 'Reports unresolved upstream upgrade constraints and dependency limits.',
  'scripts/selection_acceptance.mjs': 'Runs source/render selection contract acceptance suites.',
  'scripts/sync-rust-minimum.mjs': 'Synchronizes the Rust manifest minimum with the selected stable toolchain.',
  'scripts/uninstall_smoke.mjs': 'Verifies installer uninstall cleanup on supported package paths.',
  'scripts/updater_config_audit.mjs': 'Audits updater metadata, signatures, URLs, and release configuration.',
  'scripts/upgrade-plan.mjs': 'Builds the reviewed dependency/toolchain upgrade plan.',
  'scripts/upgrade-process.mjs': 'Executes one resumable upgrade process step.',
  'scripts/upgrade-snapshot.mjs': 'Creates/restores project metadata snapshots for upgrade rollback.',
  'scripts/update-pnpm.mjs': 'Updates the active pnpm installation and verifies the resolved stable command.',
  'scripts/update-wcagate.mjs': 'Keeps WCAGate on github:imyourboyroy/WCAGate with no commit or tag pin so installs follow latest upstream.',
  'scripts/verify_dependencies.mjs': 'Runs the project dependency, security, build, accessibility, and native gates.',
  'scripts/verify-toolchains.mjs': 'Checks Node, pnpm, Rust, Cargo, and required toolchain compatibility.',
  'scripts/visual_acceptance.mjs': 'Runs curated visual-editor unit/integration acceptance suites.',
  'scripts/measure_mount_tasks.mjs': 'Manual Chromium measurement of large-document open under CPU throttling: time to first block, completion, longest tasks, CPU-profile and trace attribution (not a gate).',
  'scripts/fixtures/large-doc.html': 'Browser fixture page: the real application opening a pre-rendered MDRF frame for mount profiling.',
  'scripts/fixtures/large-doc.ts': 'Simulated Tauri IPC serving a pre-rendered MDRF frame to the real application shell for mount profiling.',
  'scripts/measure_render_frame.mjs': 'Manual Chromium measurement of rendered-frame decode, mount, and heap cost against the JSON-era payload (not a gate).',
  'scripts/lint-scripts.mjs': 'Syntax-checks every project script with node --check without adding a dependency.',
  'scripts/verify-release-manifest.mjs': 'Verifies release assets and the draft or published updater latest.json, including minisign signatures, before and after publication.',
  'scripts/lib/browser.mjs': 'Shared Vite dev server plus headless Chromium harness for the browser gates, bound to a free port.',
  'scripts/lib/process.mjs': 'Shared shell-free process spawning with validated Windows pnpm/npm shim handling.',
  'scripts/lib/target.mjs': 'Shared Rust target-triple parsing for build staging and native smoke checks.',
  'scripts/lib/updater-manifest.mjs': 'Pure updater release verification: asset/manifest structure and minisign Ed25519 signature checks.',
  'scripts/fixtures/media-privacy.html': 'Vite-served page for the remote-media privacy browser gate.',
  'scripts/fixtures/media-privacy-fixture.ts': 'Mounts MarkdownView with toggleable remote media for the privacy browser gate.',
  'scripts/workflow-comments.mjs': 'Maintains stable comments and metadata in GitHub workflows.',
  'scripts/fixtures/block-drag-fixture.ts': 'Mounts a small mapped MarkdownView fixture and records the source-safe move result.',
  'scripts/fixtures/block-drag.html': 'Vite-served browser fixture page for real mouse-driven block-move verification.',
  'scripts/fixtures/mermaid-visual.ts': 'Loads the Mermaid Markdown fixture through the production rich-content renderer and asserts visible native SVG labels.',
  'scripts/fixtures/mermaid-visual.html': 'Vite-served visual fixture page for inspecting the Mermaid Markdown rendering path.',
  'scripts/fixtures/app-review.html': 'Vite-served application review fixture shell for lifecycle and accessibility evidence.',
  'scripts/fixtures/app-review.ts': 'Simulated native bridge and real App shell fixture used by browser review gates.',
  'scripts/fixtures/acceptance-video.webm.base64': 'Small checked-in media fixture used to exercise packaged local-video streaming.',

  'README.md': 'Published user/developer guide for installation, usage, commands, releases, and limitations.',
  'mobile_todo.md': 'Android/mobile product contract, workstreams, non-goals, and acceptance gates.',
  'AGENTS.md': 'Repository operating contract, invariants, required workflows, and safety boundaries.',
  'IMPLEMENTATION_STATUS.md': 'Current implementation checkpoint and evidence summary.',
  'MEMORY.md': 'Local continuity record of architecture decisions, validation, risks, and next actions.',
  'SECURITY.md': 'Security model, audit findings, upstream advisories, and unresolved platform boundaries.',
  'package.json': 'Frontend package metadata, dependency versions, and maintenance/build scripts.',
  'pnpm-workspace.yaml': 'pnpm workspace and build-approval configuration.',
  'pnpm-lock.yaml': 'Resolved JavaScript dependency graph.',
  'tsconfig.json': 'TypeScript compiler configuration for Svelte and native-aligned types.',
  'vite.config.ts': 'Vite/Rolldown entry, lazy chunk, alias, and production build configuration.',
  'vitest.config.ts': 'Vitest environment, pooling, timeout, and test-discovery configuration.',
  'rust-toolchain.toml': 'Stable Rust channel and rustfmt/Clippy component selection.',
  'src-tauri/Cargo.toml': 'Rust package metadata, compiler floor, Tauri dependencies, and native features.',
  'src-tauri/Cargo.lock': 'Resolved Rust dependency graph.',
  'src-tauri/tauri.conf.json': 'Default Tauri window, bundle, CSP, file association, and updater configuration.',
  'src-tauri/tauri.release.conf.json': 'Release-only signing and updater overlay configuration.',
  'src-tauri/capabilities/default.json': 'Explicit webview permissions and command capabilities.',
  '.github/workflows/ci.yml': 'Quality, security, cross-platform build, and test automation.',
  '.github/workflows/release.yml': 'Signed six-family release build, publication, and post-publication verification.',
  '.gitignore': 'Generated output, local credentials, runtime state, and continuity-file boundaries.',
  'docs/PHASE-0-PERFORMANCE.md': 'Phase 0 performance matrix, baseline, budgets, and evidence limits.',
  'docs/PHASE-1-PERFORMANCE.md': 'Phase 1 optimization results, deltas, and remaining packaged gates.',
  'LICENSE': 'MIT license text.',
}));

function relativePath(filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function collectFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectFiles(filePath);
    if (!entry.isFile()) return [];
    return [filePath];
  });
}

function isTestFile(filePath) {
  return /(?:\.test|\.benchmark\.test)\.(?:ts|mjs)$/.test(filePath);
}

function humanTestTarget(filePath) {
  return path.basename(filePath)
    .replace(/\.benchmark\.test\.(?:ts|mjs)$/, '')
    .replace(/\.test\.(?:ts|mjs)$/, '')
    .replace(/[-_]/g, ' ');
}

function summaryFor(filePath) {
  if (summaries.has(filePath)) return summaries.get(filePath);
  if (isTestFile(filePath)) {
    const benchmark = filePath.includes('.benchmark.test.');
    return `${benchmark ? 'Opt-in benchmark' : 'Focused regression tests'} for ${humanTestTarget(filePath)}.`;
  }
  throw new Error(`Missing architecture summary for ${filePath}`);
}

function metricsFor(filePath) {
  const text = fs.readFileSync(path.join(root, filePath), 'utf8').replace(/\r\n|\r/g, '\n');
  const logicalLines = text.length === 0
    ? 0
    : text.split(/\r\n|\n|\r/).length - (/(?:\r\n|\n|\r)$/.test(text) ? 1 : 0);
  return { path: filePath, lines: logicalLines, bytes: Buffer.byteLength(text, 'utf8'), test: isTestFile(filePath) };
}

function formatNumber(value) {
  return value.toLocaleString('en-US');
}

function table(rows) {
  const header = '| File | Lines | Bytes | Summary |\n| --- | ---: | ---: | --- |';
  const body = rows.map((row) => `| \`${row.path}\` | ${formatNumber(row.lines)} | ${formatNumber(row.bytes)} B | ${summaryFor(row.path)} |`);
  return [header, ...body].join('\n');
}

function totals(rows) {
  return `${formatNumber(rows.length)} files / ${formatNumber(rows.reduce((sum, row) => sum + row.lines, 0))} lines / ${formatNumber(rows.reduce((sum, row) => sum + row.bytes, 0))} B`;
}

function section(title, rows, note) {
  return [`### ${title}`, '', note, '', table(rows), ''].join('\n');
}

const discovered = sourceRoots.flatMap((sourceRoot) => collectFiles(path.join(root, sourceRoot)))
  .map(relativePath)
  .filter((filePath) => filePath !== 'ARCHITECTURE.md');
const discoveredPaths = new Set(discovered);
const allPaths = [...new Set([...discovered, ...keyFiles])]
  .filter((filePath) => filePath !== 'ARCHITECTURE.md' && fs.existsSync(path.join(root, filePath)))
  .sort();
const rows = allPaths.map(metricsFor);
const missingSummaries = rows.filter((row) => !summaries.has(row.path) && !isTestFile(row.path)).map((row) => row.path);
if (missingSummaries.length) {
  // Report every missing entry at once so one pass can add them all.
  console.error(`Missing architecture summary (add a curated entry to scripts/architecture_inventory.mjs) for:\n${missingSummaries.map((filePath) => `  ${filePath}`).join('\n')}`);
  process.exit(1);
}
const runtimeRows = rows.filter((row) => discoveredPaths.has(row.path)
  && !row.test
  && row.path !== 'scripts/architecture_inventory.mjs');
const testRows = rows.filter((row) => row.test);
const frontendRows = runtimeRows.filter((row) => row.path.startsWith('src/') && !row.path.startsWith('src/lib/'));
const libraryRows = runtimeRows.filter((row) => row.path.startsWith('src/lib/'));
const nativeRows = runtimeRows.filter((row) => row.path.startsWith('src-tauri/src/'));
const scriptRows = rows.filter((row) => !row.test && row.path.startsWith('scripts/'));
const configRows = rows.filter((row) => !discoveredPaths.has(row.path));
const largestRows = [...runtimeRows].sort((left, right) => right.bytes - left.bytes).slice(0, 12);

const generated = [
  '## Cold-start file inventory',
  '',
  'This section is generated by `pnpm architecture:refresh` and validated by',
  '`pnpm architecture:check`. It intentionally excludes this document itself,',
  'generated output, dependency trees, and build artifacts. Bytes are raw UTF-8',
  'file sizes; lines are logical source lines with a terminal newline excluded.',
  'The check enforces the file set and each file summary; line and byte counts',
  'are a snapshot from the last refresh and are not enforced, so editing a file',
  'does not by itself make the check fail.',
  '',
  `Inventory totals: ${totals(rows)}. Runtime (excluding this generator): ${totals(runtimeRows)}. Tests/benchmarks: ${totals(testRows)}.`,
  '',
  '### Read first',
  '',
  '| Priority | File | Why it matters |',
  '| ---: | --- | --- |',
  '| 1 | `AGENTS.md` → `ARCHITECTURE.md` → `README.md` | Operating contract, stable ownership map, and user/developer workflow. |',
  '| 2 | `src/App.svelte` → `src/components/DocumentSurface.svelte` | Shell state authority and the two-pane document surface. |',
  '| 3 | `src/lib/document-revision.ts` → `src/lib/selection-bridge.ts` → `src/lib/source-map.ts` | Exact revision-bound selection and source-coordinate contract. |',
  '| 4 | `src/lib/render-controller.ts` → `src/lib/rendered-snapshot-cache.ts` → `src/lib/latest-task-queue.ts` | Render coalescing, stale-result protection, and bounded reuse. |',
  '| 5 | `src-tauri/src/lib.rs` → `src-tauri/src/store.rs` → `src-tauri/src/markdown.rs` → `src-tauri/src/security.rs` | IPC registration, persistence, rendering, and native security boundaries. |',
  '| 6 | `src-tauri/src/store_*.rs` → `src-tauri/src/source_format.rs` → `src-tauri/src/markdown_source_map.rs` | Native domain ownership and authored-source preservation. |',
  '',
  '### Largest maintained runtime files',
  '',
  '| File | Lines | Bytes | Summary |',
  '| --- | ---: | ---: | --- |',
  ...largestRows.map((row) => `| \`${row.path}\` | ${formatNumber(row.lines)} | ${formatNumber(row.bytes)} B | ${summaryFor(row.path)} |`),
  '',
  section('Frontend UI, components, and styles', frontendRows, 'Start with `App.svelte` for state ownership, then move to the focused component or stylesheet named by the behavior under investigation.'),
  section('Frontend libraries and contracts', libraryRows, 'These modules are the preferred home for pure transitions, source-coordinate rules, bounded queues, and testable browser adapters.'),
  section('Native Rust core', nativeRows, 'Rust owns filesystem, security, decoding, rendering, persistence, workspace indexing, and native integration. `store.rs` reexports the split store domains.'),
  section('Maintenance, build, and acceptance scripts', scriptRows, 'Use these scripts through the package commands documented in `README.md`; they are project-scoped and should preserve dry-run/apply boundaries.'),
  section('Tests and benchmarks', testRows, 'Test filenames map directly to the production contract they exercise. Benchmark files are opt-in and do not run in the normal suite.'),
  section('Configuration, workflows, and project documents', configRows, 'These files define toolchains, dependency graphs, packaging, permissions, CI, and the human-facing project contract.'),
  '### Inventory maintenance',
  '',
  '- Run `pnpm architecture:check` in verification to fail when a maintained file is missing from, or extra in, this inventory or when a summary drifts.',
  '- Run `pnpm architecture:refresh` after adding, removing, or renaming a maintained file, or when the recorded line/byte counts should be refreshed.',
  '- Add a curated summary to `scripts/architecture_inventory.mjs` when a new maintained file is introduced; do not accept an opaque fallback summary.',
].join('\n');

function replaceGeneratedSection(document) {
  const checkpointHeading = '\n## Current architecture checkpoint';
  const start = document.indexOf(generatedStart);
  const end = document.indexOf(generatedEnd);
  const hasMarkers = start >= 0 && end >= start;
  const before = hasMarkers
    ? document.slice(0, start).trimEnd()
    : document.slice(0, document.indexOf(checkpointHeading)).trimEnd();
  const after = hasMarkers
    ? document.slice(end + generatedEnd.length).trim()
    : document.slice(document.indexOf(checkpointHeading)).trim();
  if (!after) throw new Error('Could not locate the architecture checkpoint heading');
  return `${before}\n\n${generatedStart}\n${generated}\n${generatedEnd}\n\n${after}\n`;
}

const current = fs.readFileSync(architecturePath, 'utf8').replace(/\r\n|\r/g, '\n');
const next = replaceGeneratedSection(current);

/**
 * Compare the recorded inventory with the tree without comparing line or byte
 * counts: every expected file must be listed exactly once per table with its
 * curated summary, and nothing stale may remain. Returns failure messages.
 */
function inventoryDrift(document, expectedRows) {
  const start = document.indexOf(generatedStart);
  const end = document.indexOf(generatedEnd);
  if (start < 0 || end < start) return ['ARCHITECTURE.md has no generated inventory section'];
  const recorded = new Map();
  const summaryConflicts = [];
  for (const line of document.slice(start, end).split('\n')) {
    const match = /^\| `([^`]+)` \| [\d,]+ \| [\d,]+ B \| (.*) \|$/.exec(line);
    if (!match) continue;
    const [, filePath, summary] = match;
    if (recorded.has(filePath) && recorded.get(filePath) !== summary) summaryConflicts.push(filePath);
    recorded.set(filePath, summary);
  }
  const failures = [];
  const expected = new Map(expectedRows.map((row) => [row.path, summaryFor(row.path)]));
  for (const [filePath, summary] of expected) {
    if (!recorded.has(filePath)) failures.push(`not listed: ${filePath}`);
    else if (recorded.get(filePath) !== summary) failures.push(`summary changed: ${filePath}`);
  }
  for (const filePath of recorded.keys()) {
    if (!expected.has(filePath)) failures.push(`stale entry (file no longer maintained): ${filePath}`);
  }
  for (const filePath of summaryConflicts) failures.push(`inconsistent summaries across tables: ${filePath}`);
  return failures;
}

if (cli.check) {
  const drift = inventoryDrift(current, rows);
  if (drift.length) {
    console.error('ARCHITECTURE.md inventory is out of date; run pnpm architecture:refresh');
    console.error(drift.join('\n'));
    if (cli.debug) console.error(`Expected ${rows.length} files; recorded inventory differs as listed above.`);
    process.exitCode = 1;
  } else {
    console.log(`Architecture inventory lists all ${rows.length} maintained files (counts are a refresh-time snapshot, not enforced).`);
  }
} else {
  fs.writeFileSync(architecturePath, next, 'utf8');
  console.log(`Architecture inventory refreshed (${totals(rows)}).`);
}
